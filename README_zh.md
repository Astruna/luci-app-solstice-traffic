<div align="center">

# luci-app-solstice-traffic

**面向 OpenWrt 23.05+ 的轻量级内核精准三路（直连 / 代理 / 其他）与双栈终端流量统计插件**

[English](README.md) | 简体中文

[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%2B-00B5E2?style=flat-square&logo=openwrt&logoColor=white)](https://openwrt.org/)
[![License](https://img.shields.io/badge/License-Apache--2.0-2563EB?style=flat-square)](LICENSE)
[![Engine](https://img.shields.io/badge/统计内核-nftables%20零拷贝-10B981?style=flat-square)](#)
[![Theme](https://img.shields.io/badge/主题兼容-Shadow%20DOM%20全主题通用-38BDF8?style=flat-square)](#)

</div>

---

## 效果预览

<table>
  <tr>
    <td align="center"><b>日间模式（默认展示过去 24 小时）</b></td>
    <td align="center"><b>夜间模式（自动适配暗夜）</b></td>
  </tr>
  <tr>
    <td><img src="design/traffic-day.png" alt="流量统计日间模式" /></td>
    <td><img src="design/traffic-night.png" alt="流量统计夜间模式" /></td>
  </tr>
</table>

<details>
<summary>移动端响应式预览</summary>
<br />
<p align="center">
  <img src="design/traffic-mobile.png" alt="流量统计移动端视图" width="360" />
</p>
</details>

---

## 核心特性

### 100% 互斥三路内核精准归类
三路流量相加严格等于 WAN 真实吞吐，**无重复计数、无漏记**：
- **普通直连**：内核绕过直连 + Mihomo / OpenClash `DIRECT` 规则直连流量。
- **mihomo 代理**：经代理节点出站的真实代理流量。支持 `routing-mark: 356`（`0x164`）内核标记与动态代理 GID 识别；在 TUN / fake-ip 未打标场景下自动回退至本机回环 Controller API 按连接增量精准拆分，**彻底规避 `utun` 重复计数**。
- **其他连接**：WireGuard 等 VPN 隧道外层加密流量（自动识别监听端口）与路由器本机控制面流量。
- **多 WAN / 多 LAN 自动发现**：自动识别物理与 PPPoE 上联口及 LAN 网桥，自动排除 VPN / TUN / 虚拟网桥以防双计。
- **流卸载状态感知**：自动检测 `fw4` 硬件/软件 Flow Offloading 是否开启，并在界面明确提示。

### IPv4 + IPv6 双栈按终端统计
- 内核 `nftables` 动态集合（`lan_rx_dev` / `lan_tx_dev` + `lan_rx_dev6` / `lan_tx_dev6`）零拷贝记录局域网设备流量，完整覆盖 **直连、Redir-Host、TProxy、混合模式与 Fake-IP TUN**（`count_lan_proxy_in` / `count_lan_proxy_out`）。
- 通过 IPv6 邻居表按 MAC 自动归并双栈终端流量，支持 DHCP 变更后的 MAC/IP 平滑迁移。
- **16 类物理轮廓硬件图标 + MAC OUI / 主机名双重识别**：
  - 精准识别常见 **NAS**（群晖、威联通、飞牛 fnOS、绿联、极空间、铁威马、爱速特、TrueNAS、Unraid、OMV、西数 My Cloud、Drobo、Thecus）、**服务器 / 虚拟化**（PVE、VMware、KVM、Docker、Linux）、**路由 / AP**、**交换机**、**笔记本**、**台式机**、**手机**、**平板**、**智能手表**、**游戏主机**（PS5 / Xbox / Switch / Steam Deck）、**电视 / 盒子**、**智能音箱**、**摄像头**、**打印机**、**智能家电 IoT** 及通用终端。

### 极低开销、保护闪存、固件升级保留历史
- **零侵入规则隔离**：独立 `table inet solstice_traffic`，绝不修改 `fw4` 或 OpenClash 原有规则。
- **零日志刷屏**：采用极简 `procd` 守护循环（`daemon.sh`，60 秒采样 + `SIGTERM` 关机落盘），告别每分钟 `crond` 日志刷屏。
- **RAM 暂存 + 升级持久化**：采样写入内存（`/tmp/solstice-traffic.json`），每 15 分钟原子落盘至 `/etc/solstice-traffic/data.json`；内置 `/lib/upgrade/keep.d/luci-app-solstice-traffic`，**OpenWrt `sysupgrade` 升级固件后自动保留 24 小时 / 30 天 / 12 个月历史数据**。
- **NTP 校时前时钟保护**：在无 RTC 的路由器联网校时前自动锁存，防止时钟回跳污染历史统计桶。

### 全主题通用专页 & Solstice 主题深度联动
- 入口位于 **状态 → 流量统计**（`admin/status/solstice_traffic`），全程 Shadow DOM 隔离，在 **Solstice、Bootstrap、Argon 或任意其他 LuCI 主题**下均保持一致的精致观感。
- 默认展示 **过去 24 小时**，支持 `24h / 7d / 30d / 12m` 切换、三路堆叠趋势柱图、占比环形图、24 小时时段活跃热力、终端搜索筛选、居中 **Air V 详情弹窗**（手机端自动变为底部抽屉）与一键 **CSV 导出**。
- **与 [`luci-theme-solstice`](https://github.com/Astruna/luci-theme-solstice) 自动联动**：同时安装 Solstice 主题时，自动为系统总览页提供直连 / 代理 / 其他实时分流占比与今日终端累计流量。

---

## 架构与数据留存

| 项目 | 说明 |
|---|---|
| **nftables 独立表** | `table inet solstice_traffic`（通过 `/etc/hotplug.d/iface` 监听 `ifup` / `ifupdate` 自动重载） |
| **采集器** | `/usr/libexec/solstice-traffic/collect.uc`（ucode 实现，由 `procd` 每 60 秒调度） |
| **ubus 接口** | `ubus call luci.solstice-traffic summary`（只读 rpcd ucode 接口） |
| **内存 / 闪存路径** | `/tmp/solstice-traffic.json`（实时）→ `/etc/solstice-traffic/data.json`（每 15 分钟原子落盘） |
| **历史留存周期** | 按小时（近 48h / 展示 24h）、按天（近 31d / 展示 7d 与 30d）、按月（近 12m） |

---

## 系统要求与兼容性

| 项目 | 要求 |
|---|---|
| **OpenWrt 版本** | **23.05+**（已在 OpenWrt `23.05.4` aarch64/nginx 与 `25.12` x86_64/uHTTPd 实机验证；**不支持** 22.03 及更早版本） |
| **依赖组件** | `luci-base`、`nftables-json`、`ucode`、`ucode-mod-fs`、`ucode-mod-uci`、`rpcd-mod-ucode` |
| **LuCI 主题** | 全主题通用（独立运行；配合 `luci-theme-solstice` 自动开启总览页联动） |

---

## 安装指南

### 一键安装脚本（推荐，从 GitHub Releases 自动安装）

在 OpenWrt 23.05+ 路由器 SSH 中执行（自动识别 `opkg` / `apk`、校验 SHA256、自动启用并启动统计服务）：

```sh
sh -c "$(wget -qO- https://raw.githubusercontent.com/Astruna/luci-app-solstice-traffic/master/install.sh)"
```

可选参数：`--version v1.0`（或 `v1.0-rc1`）、`--uninstall`（卸载并保留历史数据 `/etc/solstice-traffic/data.json`）或 `--purge`（彻底卸载含历史数据）。
安装完成后，可在 **状态 → 流量统计** 顶栏点击**版本胶囊（如 `v0.1.0`）**直接检查并一键更新；若同时安装了 Solstice 主题，也可在 **系统 → Solstice 设置 → 版本与更新** 中统一管理更新。

### 方式一：安装 GitHub Releases 的 `.ipk`（OpenWrt 23.05 / 24.10）

前往 [Releases](../../releases) 下载 `luci-app-solstice-traffic_<版本>-1_all.ipk` 到路由器并执行：

```sh
opkg update
opkg install ./luci-app-solstice-traffic_1.0-1_all.ipk
```

### 方式二：覆盖包安装 `.tar.gz`（OpenWrt 25.12 `apk` / 通用 23.05+）

从 [Releases](../../releases) 下载 `luci-app-solstice-traffic-<版本>.tar.gz` 并核对 `SHA256SUMS` 后解压：

```sh
tar -xzf luci-app-solstice-traffic-1.0.tar.gz -C /
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/rpcd restart
/etc/init.d/solstice-traffic enable
/etc/init.d/solstice-traffic start
```

### 方式三：从源码或 OpenWrt SDK 构建

```sh
# 通过 OpenWrt SDK 编译
make package/luci-app-solstice-traffic/compile V=s

# 或本地零依赖直接打包 .tar.gz + .ipk + SHA256SUMS + latest.json
python3 tools/package.py --ipk --release-meta
```

### 可选：为 OpenClash 代理出站附加精确内核标记

在 `/etc/openclash/custom/openclash_custom_overwrite.sh` 末尾追加以下一行，可在内核层直接以 `0x164`（`356`）精准区分代理出站：

```sh
[ -x /usr/libexec/solstice-traffic/openclash-mark.rb ] && ruby /usr/libexec/solstice-traffic/openclash-mark.rb "$CONFIG_FILE" >> "$LOG_FILE" 2>&1 || true
```

---

## 健康检查与卸载

### SSH 验证运行状态

```sh
ubus call luci.solstice-traffic summary
nft list table inet solstice_traffic
```

### 卸载插件

```sh
# 若通过 opkg 安装
opkg remove luci-app-solstice-traffic

# 若通过 tar.gz 覆盖包安装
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

*（历史流量数据 `/etc/solstice-traffic/data.json` 默认保留，如需彻底清除可手动删除 `/etc/solstice-traffic`。）*

---

## 本地测试

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tests/traffic.cjs
```

---

## 开源协议

基于 [Apache License 2.0](LICENSE) 开源。
