<div align="center">

# luci-app-solstice-traffic

**Kernel-accurate direct / proxy / VPN & dual-stack per-device traffic monitor for OpenWrt 23.05+.**

English | [简体中文](README_zh.md)

[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%2B-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![License](https://img.shields.io/badge/License-Apache--2.0-2563EB?style=flat-square)](LICENSE)
[![Engine](https://img.shields.io/badge/Accounting-nftables%20Kernel-10B981?style=flat-square)](#)
[![Theme](https://img.shields.io/badge/LuCI%20Themes-Universal%20Shadow%20DOM-38BDF8?style=flat-square)](#)

</div>

---

## Preview

<table>
  <tr>
    <td align="center"><b>Day Mode (24h Default View)</b></td>
    <td align="center"><b>Night Mode (Dark Adaptive)</b></td>
  </tr>
  <tr>
    <td><img src="design/traffic-day.png" alt="Solstice Traffic Day Mode" /></td>
    <td><img src="design/traffic-night.png" alt="Solstice Traffic Night Mode" /></td>
  </tr>
</table>

<details>
<summary>Mobile responsive preview</summary>
<br />
<p align="center">
  <img src="design/traffic-mobile.png" alt="Solstice Traffic Mobile View" width="360" />
</p>
</details>

---

## Highlights

### 100% Mutually Exclusive 3-Way Kernel Accounting
All traffic buckets sum cleanly to your router's real WAN throughput with **zero double-counting**:
- **Direct**: Kernel bypass direct traffic + Mihomo / OpenClash `DIRECT`-rule traffic.
- **mihomo Proxy**: Real proxy node outbound traffic. Supports exact `routing-mark: 356` (`0x164`) kernel marking with dynamic proxy GID detection, and automatically falls back to per-connection delta accounting from the loopback Controller API (`127.0.0.1`) in TUN / fake-ip setups — **zero `utun` double-counting**.
- **Other**: WireGuard / VPN outer encrypted tunnels (listen ports auto-detected) and router-originated control-plane traffic.
- **Multi-WAN & Multi-LAN Aware**: Automatically discovers physical/PPPoE uplinks and LAN bridges while filtering out VPN, TUN, and virtual bridges.
- **Flow Offloading Awareness**: Automatically detects when `fw4` software/hardware flow offloading is active and displays a clear notice in the UI.

### Dual-Stack IPv4 + IPv6 Per-Device Monitor
- Zero-copy `nftables` dynamic sets (`lan_rx_dev` / `lan_tx_dev` + `lan_rx_dev6` / `lan_tx_dev6`) capture LAN device traffic across **Direct, Redir-Host, TProxy, Mixed, and Fake-IP TUN** proxy modes (`count_lan_proxy_in` / `count_lan_proxy_out`).
- Automatically merges IPv6 neighbor traffic into each dual-stack client by MAC address, and tracks DHCP MAC/IP migrations seamlessly.
- **16 Hardware-Silhouette Device Icons** with **MAC OUI + hostname/model dual recognition**:
  - Dedicated recognition for **NAS** (Synology, QNAP, fnOS, UGREEN, ZSpace, TerraMaster, Asustor, TrueNAS, Unraid, OMV, WD My Cloud, Drobo, Thecus), **Servers / Hypervisors** (Proxmox PVE, VMware ESXi, QEMU/KVM, Docker, Linux), **Routers / APs**, **Switches**, **Laptops**, **Desktops**, **Phones**, **Tablets**, **Smartwatches**, **Game Consoles** (PS5 / Xbox / Switch / Steam Deck), **TVs**, **Smart Speakers**, **Cameras**, **Printers**, **Smart Home IoT**, and generic endpoints.

### Ultra-Lightweight, Flash-Friendly & Upgrade-Safe
- **Zero Side Effects**: Uses an isolated `table inet solstice_traffic` — never mutates `fw4` or OpenClash rules.
- **Zero Cron Spam**: Driven by a minimal `procd` daemon (`daemon.sh`, 60s sampling + graceful `SIGTERM` flush) instead of per-minute `crond` jobs.
- **Flash-Wear Protection & `sysupgrade` Persistence**: Samples write to RAM (`/tmp/solstice-traffic.json`) and flush atomically to `/etc/solstice-traffic/data.json` every 15 minutes; ships `/lib/upgrade/keep.d/luci-app-solstice-traffic` so **24h / 30d / 12m history survives OpenWrt firmware upgrades**.
- **Pre-NTP Clock Guard**: Protects historical buckets against corrupted timestamps on routers without an RTC before NTP synchronizes.

### Theme-Agnostic LuCI View & Solstice Integration
- Accessible under **Status → Traffic Statistics** (`admin/status/solstice_traffic`), encapsulated inside Shadow DOM so it renders cleanly under **Solstice, Bootstrap, Argon, or any other LuCI theme**.
- Defaults to **Last 24 Hours** with instant switches for `24h` / `7d` / `30d` / `12m`, stacked trend chart, 3-way distribution donut, 24h activity profile, searchable/filterable device table, centered **Air V detail modal** (auto bottom-sheet on mobile), and one-click **CSV export**.
- **Optional Companion to [`luci-theme-solstice`](https://github.com/Astruna/luci-theme-solstice)**: When installed alongside Solstice, automatically feeds real-time 3-way traffic split and per-device daily totals into the Solstice Overview dashboard.

---

## Architecture & Data Retention

| Item | Detail |
|---|---|
| **nftables Table** | `table inet solstice_traffic` (auto-reloaded via `/etc/hotplug.d/iface` on `ifup` / `ifupdate`) |
| **Collector** | `/usr/libexec/solstice-traffic/collect.uc` (ucode, 60s interval via `procd`) |
| **ubus API** | `ubus call luci.solstice-traffic summary` (read-only rpcd ucode endpoint) |
| **RAM / Flash Storage** | `/tmp/solstice-traffic.json` (live) → `/etc/solstice-traffic/data.json` (atomic flush every 15 min) |
| **Retention Windows** | Hourly (last 48h / 24h view), Daily (last 31d / 7d & 30d views), Monthly (last 12m) |

---

## Requirements & Compatibility

| Component | Requirement |
|---|---|
| **OpenWrt Version** | **23.05+** (Tested on OpenWrt `23.05.4` aarch64/nginx & `25.12` x86_64/uHTTPd; OpenWrt 22.03 and earlier are **not** supported) |
| **Dependencies** | `luci-base`, `nftables-json`, `ucode`, `ucode-mod-fs`, `ucode-mod-uci`, `rpcd-mod-ucode` |
| **LuCI Themes** | Universal (works standalone on any theme; enhanced overview integration with `luci-theme-solstice`) |

---

## Installation

### One-Line Install from GitHub Releases (Recommended)

Run on your OpenWrt 23.05+ router via SSH (auto-detects `opkg` / `apk`, verifies SHA256, enables & starts the collector daemon):

```sh
sh -c "$(wget -qO- https://raw.githubusercontent.com/Astruna/luci-app-solstice-traffic/master/install.sh)"
```

Optional flags: `--version v1.0` (or `v1.0-rc1`), `--uninstall` (preserves `/etc/solstice-traffic/data.json`), or `--purge` (also removes history).
After installation, click the **version pill (`v0.1.0`)** in the top bar of **Status → Traffic Statistics** (or **System → Solstice Settings → Version & Updates** when using `luci-theme-solstice`) to check and install updates in one click.

### Option 1: Install `.ipk` from GitHub Releases (OpenWrt 23.05 / 24.10)

Download `luci-app-solstice-traffic_<version>-1_all.ipk` from [Releases](../../releases) to your router and run:

```sh
opkg update
opkg install ./luci-app-solstice-traffic_1.0-1_all.ipk
```

### Option 2: Install `.tar.gz` Overlay (OpenWrt 25.12 `apk` / Any 23.05+)

Download `luci-app-solstice-traffic-<version>.tar.gz` from [Releases](../../releases), verify `SHA256SUMS`, and extract:

```sh
tar -xzf luci-app-solstice-traffic-1.0.tar.gz -C /
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
/etc/init.d/solstice-traffic enable
/etc/init.d/solstice-traffic start
```

### Option 3: Build from Source / OpenWrt SDK

```sh
# OpenWrt SDK
make package/luci-app-solstice-traffic/compile V=s

# Or build standalone .tar.gz + .ipk locally with zero SDK required
python3 tools/package.py --ipk --release-meta
```

### Optional: Kernel-Mark OpenClash Proxy Outbound

To enable exact kernel-level `0x164` (`356`) marking in OpenClash (even without Controller API fallback), append to `/etc/openclash/custom/openclash_custom_overwrite.sh`:

```sh
[ -x /usr/libexec/solstice-traffic/openclash-mark.rb ] && ruby /usr/libexec/solstice-traffic/openclash-mark.rb "$CONFIG_FILE" >> "$LOG_FILE" 2>&1 || true
```

---

## Verification & Uninstall

### Verify Service Health via SSH

```sh
ubus call luci.solstice-traffic summary
nft list table inet solstice_traffic
```

### Uninstall

```sh
# If installed via opkg
opkg remove luci-app-solstice-traffic

# If installed via tarball overlay
/etc/init.d/solstice-traffic stop && /etc/init.d/solstice-traffic disable
rm -rf /www/luci-static/solstice-traffic \
       /www/luci-static/resources/view/status/solstice_traffic.js \
       /usr/libexec/solstice-traffic \
       /usr/share/rpcd/ucode/solstice_traffic.uc \
       /usr/share/rpcd/acl.d/luci-app-solstice-traffic.json \
       /usr/share/luci/menu.d/luci-app-solstice-traffic.json \
       /etc/init.d/solstice-traffic \
       /etc/hotplug.d/iface/95-solstice-traffic \
       /lib/upgrade/keep.d/luci-app-solstice-traffic
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
```

*(Historical stats in `/etc/solstice-traffic/data.json` are kept unless you explicitly remove `/etc/solstice-traffic`.)*

---

## Development & Automated Tests

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tests/traffic.cjs
```

---

## License

Licensed under the [Apache License 2.0](LICENSE).
