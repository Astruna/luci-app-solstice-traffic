include $(TOPDIR)/rules.mk

LUCI_TITLE:=Solstice Traffic - kernel-accurate direct/proxy/device traffic monitor
LUCI_DEPENDS:=+luci-base +nftables-json +ucode +ucode-mod-fs +ucode-mod-uci +rpcd-mod-ucode
LUCI_PKGARCH:=all
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

define Package/luci-app-solstice-traffic/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache/
if [ -z "$${SOLSTICE_TRAFFIC_UPDATER:-}" ]; then
  /etc/init.d/rpcd restart >/dev/null 2>&1 || true
  /etc/init.d/solstice-traffic enable >/dev/null 2>&1 || true
  /etc/init.d/solstice-traffic start >/dev/null 2>&1 || true
fi
exit 0
endef

define Package/luci-app-solstice-traffic/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/solstice-traffic stop >/dev/null 2>&1 || true
/etc/init.d/solstice-traffic disable >/dev/null 2>&1 || true
if [ -f /etc/crontabs/root ] && grep -Fq "/usr/libexec/solstice-traffic/collect.uc" /etc/crontabs/root; then
  sed -i '\#/usr/libexec/solstice-traffic/collect\.uc#d' /etc/crontabs/root 2>/dev/null || true
  /etc/init.d/cron reload >/dev/null 2>&1 || true
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk
# call BuildPackage
