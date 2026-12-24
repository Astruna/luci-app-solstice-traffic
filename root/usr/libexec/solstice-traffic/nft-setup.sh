#!/bin/sh
# Solstice Traffic: isolated nftables accounting table (zero mutation to fw4).
# Uses high ct mark bits 0x30000000 (bits 28-29) to avoid collision with
# mwan3 (0x3f00), pbr (0xff0000), and proxy marks (0x164 / 0x1 / 0x2):
#   0x10000000 = mihomo DIRECT (proxy GID, mark != 0x164)
#   0x20000000 = mihomo PROXY  (proxy GID, mark == 0x164)
#   0x30000000 = Other (WireGuard/VPN + router-originated non-proxy control traffic)
#   0x00000000 = Kernel bypass direct (LAN <-> WAN forwarded directly)

set -e

is_valid_if() {
  [ -n "$1" ] || return 1
  case "$1" in
    *[!A-Za-z0-9_.:@-]*) return 1 ;;
    *) return 0 ;;
  esac
}

# Collect all active physical/PPPoE/LTE WAN L3 devices (excluding VPN/TUN/bridges so
# WireGuard/TUN devices placed inside the firewall 'wan' zone never double-count traffic)
WAN_LIST=""
WAN_SEEN=" "
add_wan_dev() {
  is_valid_if "$1" || return 0
  case "$1" in
    lo|br-lan*|wg*|tun*|utun*|tap*|Meta|Mihomo|tailscale*|docker*|veth*) return 0 ;;
  esac
  case "$WAN_SEEN" in
    *" $1 "*) return 0 ;;
  esac
  WAN_SEEN="${WAN_SEEN}$1 "
  WAN_LIST="${WAN_LIST:+$WAN_LIST, }\"$1\""
}

# 1. Inspect firewall 'wan' zone networks (order-independent two-pass awk) + common WAN names
ZONE_NETS="$(uci -q show firewall 2>/dev/null | awk -F= '
  /\.name='\''wan'\''$/ { sub(/\.name$/, "", $1); wan[$1] = 1 }
  /\.network=/ {
    sec = $1; sub(/\.network$/, "", sec)
    val = $2; gsub(/'\''/, "", val)
    nets[sec] = nets[sec] " " val
  }
  END { for (z in wan) if (nets[z] != "") print nets[z] }
')"
for ifn in $ZONE_NETS wan wan6 wan_6 wan2 wan2_6 wwan wwan0; do
  dev="$(ubus -t 3 call "network.interface.$ifn" status 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null | head -n1)"
  [ -n "$dev" ] && add_wan_dev "$dev"
done

# 2. Always merge active IPv4/IPv6 default-route devices (covers multi-WAN / mwan3 / LTE)
for dev in $(ip -4 route show table main default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}') \
           $(ip -6 route show table main default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}'); do
  add_wan_dev "$dev"
done

if [ -z "$WAN_LIST" ]; then
  def_dev="$(uci -q get network.wan.device 2>/dev/null | awk '{print $1}')"
  is_valid_if "$def_dev" || def_dev="eth1"
  add_wan_dev "$def_dev"
fi
[ -n "$WAN_LIST" ] || WAN_LIST="\"eth1\""
WAN_MATCH="{ $WAN_LIST }"

# Collect all active LAN L3 devices (supports multi-LAN / VLAN / Guest bridges)
LAN_LIST=""
LAN_SEEN=" "
add_lan_dev() {
  is_valid_if "$1" || return 0
  [ "$1" = "lo" ] && return 0
  case "$LAN_SEEN" in
    *" $1 "*) return 0 ;;
  esac
  [ -d "/sys/class/net/$1" ] || return 0
  LAN_SEEN="${LAN_SEEN}$1 "
  LAN_LIST="${LAN_LIST:+$LAN_LIST, }\"$1\""
}

LAN_NETS="$(uci -q show firewall 2>/dev/null | awk -F= '
  /\.name='\''lan'\''$/ { sub(/\.name$/, "", $1); lan[$1] = 1 }
  /\.network=/ {
    sec = $1; sub(/\.network$/, "", sec)
    val = $2; gsub(/'\''/, "", val)
    nets[sec] = nets[sec] " " val
  }
  END { for (z in lan) if (nets[z] != "") print nets[z] }
')"
for ifn in $LAN_NETS lan; do
  dev="$(ubus -t 3 call "network.interface.$ifn" status 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null | head -n1)"
  [ -n "$dev" ] && add_lan_dev "$dev"
done
if [ -z "$LAN_LIST" ]; then
  def_lan="$(uci -q get network.lan.device 2>/dev/null | awk '{print $1}')"
  is_valid_if "$def_lan" || def_lan="br-lan"
  LAN_LIST="\"$def_lan\""
fi
LAN_MATCH="{ $LAN_LIST }"

# Detect running Mihomo/OpenClash/Nikki process GID dynamically (OpenClash uses 65534;
# standalone mihomo/nikki may run under another non-root GID or root GID 0).
PROXY_GID=""
for pname in clash mihomo; do
  for pid in $(pidof "$pname" 2>/dev/null || true); do
    g="$(awk '/^Gid:/{print $2}' "/proc/$pid/status" 2>/dev/null || true)"
    if [ -n "$g" ] && [ "$g" -gt 0 ] 2>/dev/null; then
      PROXY_GID="$g"
      break 2
    fi
  done
done

PROXY_DIRECT_OUT="# no non-root proxy GID detected"
PROXY_OTHER_OUT="oifname $WAN_MATCH ct mark & 0x30000000 == 0 ct mark set ct mark & 0xcfffffff | 0x30000000"
PROXY_LAN_OUT4="# no non-root proxy GID detected"
PROXY_LAN_OUT6="# no non-root proxy GID detected"
if [ -n "$PROXY_GID" ]; then
  PROXY_DIRECT_OUT="oifname $WAN_MATCH meta skgid $PROXY_GID ct mark set ct mark & 0xcfffffff | 0x10000000 return"
  PROXY_OTHER_OUT="oifname $WAN_MATCH meta skgid != $PROXY_GID ct mark & 0x30000000 == 0 ct mark set ct mark & 0xcfffffff | 0x30000000"
  PROXY_LAN_OUT4="oifname $LAN_MATCH meta skgid $PROXY_GID meta l4proto { tcp, udp } th sport != { 53, 80, 443, 7874, 9090 } meta nfproto ipv4 ip daddr != { 224.0.0.0/4, 255.255.255.255 } update @lan_rx_dev { ip daddr counter } return"
  PROXY_LAN_OUT6="oifname $LAN_MATCH meta skgid $PROXY_GID meta l4proto { tcp, udp } th sport != { 53, 80, 443, 7874, 9090 } meta nfproto ipv6 ip6 daddr != { fe80::/10, ff00::/8 } update @lan_rx_dev6 { ip6 daddr counter } return"
fi

# Detect WireGuard listen ports (if wg is installed) so encrypted outer UDP counts as "other"
WG_PORTS=""
if command -v wg >/dev/null 2>&1; then
  WG_PORTS="$(wg show all listen-port 2>/dev/null | awk '$2 ~ /^[0-9]+$/ && $2 > 0 {if(!seen[$2]++){out = (out ? out "," : "") $2}} END{print out}')"
fi

WG_RULE_OUT="# no wg ports"
WG_RULE_IN="# no wg ports"
if [ -n "$WG_PORTS" ]; then
  WG_RULE_OUT="oifname $WAN_MATCH udp sport { $WG_PORTS } ct mark set ct mark & 0xcfffffff | 0x30000000 return"
  WG_RULE_IN="iifname $WAN_MATCH udp dport { $WG_PORTS } ct mark set ct mark & 0xcfffffff | 0x30000000 return"
fi

# Atomically replace only our isolated table
nft -f - <<EOF
add table inet solstice_traffic
delete table inet solstice_traffic

table inet solstice_traffic {
  counter kernel_direct_rx {}
  counter kernel_direct_tx {}
  counter mihomo_direct_rx {}
  counter mihomo_direct_tx {}
  counter mihomo_proxy_rx {}
  counter mihomo_proxy_tx {}
  counter other_rx {}
  counter other_tx {}

  set lan_rx_dev {
    type ipv4_addr
    size 4096
    flags dynamic, timeout
    timeout 24h
  }

  set lan_tx_dev {
    type ipv4_addr
    size 4096
    flags dynamic, timeout
    timeout 24h
  }

  set lan_rx_dev6 {
    type ipv6_addr
    size 4096
    flags dynamic, timeout
    timeout 24h
  }

  set lan_tx_dev6 {
    type ipv6_addr
    size 4096
    flags dynamic, timeout
    timeout 24h
  }

  chain tag_output {
    type filter hook output priority -160; policy accept;
    oifname $WAN_MATCH meta mark 0x00000164 ct mark set ct mark & 0xcfffffff | 0x20000000 return
    $PROXY_DIRECT_OUT
    $WG_RULE_OUT
    $PROXY_OTHER_OUT
  }

  chain tag_prerouting {
    type filter hook prerouting priority -160; policy accept;
    $WG_RULE_IN
  }

  chain count_wan_rx {
    type filter hook prerouting priority 0; policy accept;
    iifname $WAN_MATCH ct mark & 0x30000000 == 0x20000000 counter name "mihomo_proxy_rx" return
    iifname $WAN_MATCH ct mark & 0x30000000 == 0x10000000 counter name "mihomo_direct_rx" return
    iifname $WAN_MATCH ct mark & 0x30000000 == 0x30000000 counter name "other_rx" return
    iifname $WAN_MATCH counter name "kernel_direct_rx"
  }

  chain count_wan_tx {
    type filter hook postrouting priority 0; policy accept;
    oifname $WAN_MATCH ct mark & 0x30000000 == 0x20000000 counter name "mihomo_proxy_tx" return
    oifname $WAN_MATCH ct mark & 0x30000000 == 0x10000000 counter name "mihomo_direct_tx" return
    oifname $WAN_MATCH ct mark & 0x30000000 == 0x30000000 counter name "other_tx" return
    oifname $WAN_MATCH counter name "kernel_direct_tx"
  }

  chain count_lan_forward {
    type filter hook forward priority 0; policy accept;
    iifname $LAN_MATCH oifname != $LAN_MATCH update @lan_tx_dev { ip saddr counter }
    oifname $LAN_MATCH iifname != $LAN_MATCH ip daddr != { 224.0.0.0/4, 255.255.255.255 } update @lan_rx_dev { ip daddr counter }
    iifname $LAN_MATCH oifname != $LAN_MATCH ip6 saddr != fe80::/10 update @lan_tx_dev6 { ip6 saddr counter }
    oifname $LAN_MATCH iifname != $LAN_MATCH ip6 daddr != { fe80::/10, ff00::/8 } update @lan_rx_dev6 { ip6 daddr counter }
  }

  chain count_lan_proxy_in {
    type filter hook input priority 0; policy accept;
    iifname $LAN_MATCH meta l4proto { tcp, udp } th dport { 7890, 7891, 7892, 7893, 7894, 7895 } meta nfproto ipv4 update @lan_tx_dev { ip saddr counter } return
    iifname $LAN_MATCH meta mark 0x00000162 meta nfproto ipv4 update @lan_tx_dev { ip saddr counter } return
    iifname $LAN_MATCH meta l4proto { tcp, udp } th dport { 7890, 7891, 7892, 7893, 7894, 7895 } meta nfproto ipv6 ip6 saddr != fe80::/10 update @lan_tx_dev6 { ip6 saddr counter } return
    iifname $LAN_MATCH meta mark 0x00000162 meta nfproto ipv6 ip6 saddr != fe80::/10 update @lan_tx_dev6 { ip6 saddr counter } return
  }

  chain count_lan_proxy_out {
    type filter hook output priority 0; policy accept;
    oifname $LAN_MATCH meta l4proto { tcp, udp } th sport { 7890, 7891, 7892, 7893, 7894, 7895 } meta nfproto ipv4 ip daddr != { 224.0.0.0/4, 255.255.255.255 } update @lan_rx_dev { ip daddr counter } return
    $PROXY_LAN_OUT4
    oifname $LAN_MATCH meta l4proto { tcp, udp } th sport { 7890, 7891, 7892, 7893, 7894, 7895 } meta nfproto ipv6 ip6 daddr != { fe80::/10, ff00::/8 } update @lan_rx_dev6 { ip6 daddr counter } return
    $PROXY_LAN_OUT6
  }
}
EOF
