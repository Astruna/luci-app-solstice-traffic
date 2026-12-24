# Changelog

All notable changes to `luci-app-solstice-traffic` are documented in this file.
GitHub Releases and the in-page updater (`latest.json`) automatically sync release notes from the matching version section below.

## [Unreleased]

## v1.0 (2026-12-24)

### Highlights / 核心特性
- **100% Mutually Exclusive 3-Way Kernel Accounting / 内核级三路互斥精准统计**: Isolated `table inet solstice_traffic` cleanly separates Direct, Mihomo Proxy (`routing-mark: 356` + loopback Controller API delta fallback), and Other (WireGuard/VPN & control plane) with zero double-counting.
- **Dual-Stack IPv4 + IPv6 Per-Device Monitor / 双栈终端流量统计**: Dynamic `nftables` sets with automatic IPv6 neighbor MAC merging, 16 hardware-silhouette device icons (including NAS & servers), search/filter controls, and CSV export.
- **Flash-Friendly & Upgrade-Safe / 闪存保护与固件升级留存**: `procd` 60s sampling in RAM (`/tmp/solstice-traffic.json`) with atomic 15-minute flash flush (`/etc/solstice-traffic/data.json`, `0600`) and `sysupgrade` `keep.d` persistence.
- **Theme-Agnostic Shadow DOM View / 全主题通用视图**: Defaults to last 24h (`24h / 7d / 30d / 12m`), centered Air V detail modal (mobile bottom sheet), and automatic Overview integration when paired with `luci-theme-solstice`.
- **Built-in Updater & One-Line Installer / 在线更新与一键安装**: Top-bar version pill (`v1.0`) opens the in-page GitHub updater with fail-closed SHA256 verification and OpenWrt 23.05+ POSIX ERE `ucode` compatibility, plus one-line `install.sh` (`--uninstall` preserves historical stats).

## v1.0-rc2 (2026-12-24)

### Fixes / 修复
- **OpenWrt 23.05 `ucode` Regex Compatibility / 兼容 OpenWrt 23.05 `ucode` POSIX ERE 正则**: Replaced PCRE-only `(?:...)` and `[\s\x00-\x1f]` patterns in `install.sh` and `update.sh` with pure POSIX ERE regexes, and added static regression guards in `tests/updater.cjs`.

## v1.0-rc1 (2026-12-24)

### Highlights / 核心特性
- **100% Mutually Exclusive 3-Way Kernel Accounting / 内核级三路互斥精准统计**: Isolated `table inet solstice_traffic` cleanly separates Direct, Mihomo Proxy (`routing-mark: 356` + loopback Controller API delta fallback), and Other (WireGuard/VPN & control plane) with zero double-counting.
- **Dual-Stack IPv4 + IPv6 Per-Device Monitor / 双栈终端流量统计**: Dynamic `nftables` sets with automatic IPv6 neighbor MAC merging, 16 hardware-silhouette device icons (including NAS & servers), search/filter controls, and CSV export.
- **Flash-Friendly & Upgrade-Safe / 闪存保护与固件升级留存**: `procd` 60s sampling in RAM (`/tmp/solstice-traffic.json`) with atomic 15-minute flash flush (`/etc/solstice-traffic/data.json`, `0600`) and `sysupgrade` `keep.d` persistence.
- **Theme-Agnostic Shadow DOM View / 全主题通用视图**: Defaults to last 24h (`24h / 7d / 30d / 12m`), centered Air V detail modal (mobile bottom sheet), and automatic Overview integration when paired with `luci-theme-solstice`.
- **Built-in Updater & One-Line Installer / 在线更新与一键安装**: Top-bar version pill (`v1.0-rc1`) opens the in-page GitHub updater with fail-closed SHA256 verification, plus one-line `install.sh` (`--uninstall` preserves historical stats).
