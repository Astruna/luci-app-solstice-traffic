'use strict';
'require view';
'require rpc';
'require poll';
'require fs';

const UPDATER_BIN = '/usr/libexec/solstice-traffic/update.sh';
const REPO_URL = 'https://github.com/Astruna/luci-app-solstice-traffic';

const callSummary = rpc.declare({
  object: 'luci.solstice-traffic',
  method: 'summary',
  expect: {},
});

function parseExecJson(res) {
  const raw = res && typeof res.stdout === 'string' ? res.stdout.trim() : '';
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const idx = raw.lastIndexOf('{');
    if (idx >= 0) {
      try {
        return JSON.parse(raw.slice(idx));
      } catch {}
    }
    return null;
  }
}

return view.extend({
  handleSaveApply: null,
  handleSave: null,
  handleReset: null,

  load: function () {
    const sumP = callSummary().catch(() => ({ ok: false }));
    const verP =
      typeof fs !== 'undefined' && fs && typeof fs.exec === 'function'
        ? fs
            .exec(UPDATER_BIN, ['version'])
            .then((res) => parseExecJson(res))
            .catch(() => null)
        : Promise.resolve(null);
    return Promise.all([sumP, verP]).then(([summary, verInfo]) => ({
      summary,
      verInfo,
    }));
  },

  render: function (loaded) {
    const initial = loaded && loaded.summary ? loaded.summary : loaded;
    const verInfo = loaded && loaded.verInfo && loaded.verInfo.ok ? loaded.verInfo : null;
    const zh = /^zh/i.test(document.documentElement.lang || navigator.language);
    const t = (cn, en) => (zh ? cn : en);
    const esc = (s) =>
      String(s ?? '').replace(
        /[&<>"']/g,
        (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k],
      );

    const host = E('div', { id: 'sol-traffic-host' });
    host.style.visibility = 'hidden';
    const root = host.attachShadow({ mode: 'open' });
    const $ = (s) => root.querySelector(s);

    const syncDark = () =>
      host.classList.toggle('dark', document.documentElement.dataset.darkmode === 'true');
    syncDark();
    document.addEventListener('solstice-appearance', syncDark);
    const mo = new MutationObserver(syncDark);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-darkmode'],
    });

    const COLORS = { direct: '#0ea484', proxy: '#3374ec', other: '#8b5cf6' };
    const DEFS = [
      { key: 'direct', label: t('普通直连', 'Direct'), color: COLORS.direct, desc: t('内核绕过直连 + mihomo DIRECT 规则直连', 'Kernel bypass + mihomo DIRECT') },
      { key: 'proxy', label: t('mihomo 代理', 'mihomo Proxy'), color: COLORS.proxy, desc: t('经代理节点出站（真实节点流量消耗）', 'Outbound via proxy nodes') },
      { key: 'other', label: t('其他连接', 'Other'), color: COLORS.other, desc: t('WireGuard 等 VPN 隧道 · 系统/控制面', 'WireGuard VPN & router control') },
    ];

    const state = {
      db: initial && initial.ok ? initial : null,
      range: '24h',
      dir: 'total',
      devFilter: 'all',
      devSort: 'total',
      devQuery: '',
      sort: 'time',
      hiddenSeries: new Set(),
      selectedIdx: -1,
    };

    const fmtBytes = (b) => {
      const n = Number(b) || 0;
      if (n >= 1099511627776) return (n / 1099511627776).toFixed(2) + ' TB';
      if (n >= 107374182400) return (n / 1073741824).toFixed(1) + ' GB';
      if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
      if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
      if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
      return Math.round(n) + ' B';
    };
    const fmtPct = (v, tot) => (tot > 0 ? ((v / tot) * 100).toFixed(1) + '%' : '0.0%');
    const pickDir = (d, u) => (state.dir === 'down' ? d : state.dir === 'up' ? u : d + u);

    function getRows() {
      const db = state.db;
      if (!db) return [];
      let src = [];
      if (state.range === '24h') src = db.hours || [];
      else if (state.range === '7d') src = (db.days || []).slice(-7);
      else if (state.range === '30d') src = (db.days || []).slice(-30);
      else src = db.months || [];

      return src.map((b) => {
        const kd = Number(b.kd) || 0, ku = Number(b.ku) || 0;
        const md = Number(b.md) || 0, mu = Number(b.mu) || 0;
        const pd = Number(b.pd) || 0, pu = Number(b.pu) || 0;
        const od = Number(b.od) || 0, ou = Number(b.ou) || 0;
        const kDirect = kd + ku;
        const mDirect = md + mu;
        const direct = kDirect + mDirect;
        const proxy = pd + pu;
        const other = od + ou;
        const down = kd + md + pd + od;
        const up = ku + mu + pu + ou;
        const total = down + up;
        const chartDirect = pickDir(kd + md, ku + mu);
        const chartProxy = pickDir(pd, pu);
        const chartOther = pickDir(od, ou);
        const chartTotal = pickDir(down, up);
        const rawLabel = String(b.k || '');
        const label =
          state.range === '24h'
            ? rawLabel.slice(-5)
            : state.range === '12m'
              ? rawLabel
              : rawLabel.slice(5);
        return {
          rawKey: rawLabel,
          label: label || rawLabel,
          kDirect, mDirect, direct, proxy, other, down, up, total,
          chartDirect, chartProxy, chartOther, chartTotal,
        };
      });
    }

    let closeTimer = 0;
    let closeAnimHandler = null;
    let drawerKind = null;
    function openDrawer(title, bodyHtml, kind = 'device') {
      clearTimeout(closeTimer);
      closeTimer = 0;
      const drawer = $('#drawer');
      if (closeAnimHandler) {
        drawer.removeEventListener('animationend', closeAnimHandler);
        closeAnimHandler = null;
      }
      drawerKind = kind;
      drawer.classList.remove('closing');
      drawer.innerHTML = `<div class="dlg-head"><h2>${esc(title)}</h2><button type="button" class="dlg-close" id="drawerClose" aria-label="${t('关闭', 'Close')}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div><div class="dlg-body">${bodyHtml}</div>`;
      if (!drawer.open) drawer.showModal();
      const bodyEl = drawer.querySelector('.dlg-body');
      if (bodyEl) bodyEl.scrollTop = 0;
      $('#drawerClose').onclick = closeDrawer;
    }

    function closeDrawer() {
      const drawer = $('#drawer');
      if (!drawer || !drawer.open || drawer.classList.contains('closing')) return;
      drawer.classList.add('closing');
      const done = () => {
        clearTimeout(closeTimer);
        closeTimer = 0;
        if (closeAnimHandler) {
          drawer.removeEventListener('animationend', closeAnimHandler);
          closeAnimHandler = null;
        }
        drawerKind = null;
        drawer.classList.remove('closing');
        if (drawer.open) drawer.close();
      };
      closeAnimHandler = done;
      drawer.addEventListener('animationend', done, { once: true });
      closeTimer = setTimeout(done, 240);
    }

    const safeHref = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : '');
    const curVer = (verInfo && verInfo.current) || '0.1.0';
    const pkgMgr = (verInfo && verInfo.pkg_mgr) || 'opkg';
    const repoUrl = safeHref(verInfo && verInfo.repo_url) || REPO_URL;
    const updState = {
      busy: false,
      reloading: false,
      tone: 'idle',
      badge: t('未检查', 'Not checked'),
      msg: t('点击「检查更新」获取 GitHub 最新版本。', 'Click "Check for Updates" to query GitHub Releases.'),
      check: null,
      notes: '',
      releaseUrl: '',
      log: '',
    };

    root.innerHTML = `
      <link rel="stylesheet" href="/luci-static/solstice-traffic/traffic.css?v=12">
      <div class="top-bar">
        <div class="group">
          <span class="pill-live"><i class="dot pulse-dot"></i>${t('内核精确计数 · 每 60s 采样', 'Kernel nftables · 60s')}</span>
          <button type="button" class="pill-ver" id="verBtn" title="${t('版本信息与在线更新', 'Version & GitHub Updates')}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
            <span id="verTxt">v${esc(curVer)}</span>
          </button>
        </div>
        <div class="tools">
          <div class="seg" id="rangeSeg">
            <button type="button" data-range="24h" class="active">${t('24 小时', '24h')}</button>
            <button type="button" data-range="7d">${t('7 天', '7d')}</button>
            <button type="button" data-range="30d">${t('30 天', '30d')}</button>
            <button type="button" data-range="12m">${t('12 个月', '12m')}</button>
          </div>
          <button type="button" class="control" id="exportBtn">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16"/></svg>
            <span>${t('导出 CSV', 'Export CSV')}</span>
          </button>
        </div>
      </div>

      <section class="summary" id="summaryBar"></section>

      <section class="grid">
        <article style="--span:8">
          <div class="head">
            <div class="group">
              <h2 id="chartTitle">${t('近 30 天每日流量趋势', '30-Day Traffic Trend')}</h2>
              <small id="chartSub">${t('悬停查看精确字节拆分 · 点击图例筛选', 'Hover for breakdown')}</small>
            </div>
            <div class="tools">
              <div class="seg" id="dirSeg">
                <button type="button" data-dir="total" class="active">${t('总流量', 'Total')}</button>
                <button type="button" data-dir="down">${t('下行 ↓', 'Down ↓')}</button>
                <button type="button" data-dir="up">${t('上行 ↑', 'Up ↑')}</button>
              </div>
            </div>
          </div>
          <div class="legend" id="chartLegend"></div>
          <div class="chart-wrap" id="chartWrap">
            <svg class="chart-svg" id="mainChart"></svg>
            <div class="chart-tip" id="chartTip"></div>
          </div>
          <div class="chart-foot" id="chartFoot"></div>
        </article>

        <article style="--span:4">
          <div class="head">
            <h2>${t('分流构成', 'Traffic Split')}</h2>
            <small>${t('三类总归类（合计 100%）', 'MECE 3-Bucket')}</small>
          </div>
          <div class="donut-layout" id="donutCard"></div>
        </article>

        <article style="--span:12">
          <div class="head">
            <div class="group">
              <h2>${t('局域网终端流量统计', 'LAN Device Traffic')}</h2>
              <span class="opt-tag" id="devSummaryTag"></span>
            </div>
            <div class="tools">
              <div class="search-box">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/></svg>
                <input type="search" id="devSearch" placeholder="${t('搜索设备名 / IP / MAC…', 'Search host / IP / MAC…')}">
              </div>
              <div class="seg" id="devFilterSeg">
                <button type="button" data-devfilter="all" class="active">${t('全部', 'All')}</button>
                <button type="button" data-devfilter="wired">${t('有线', 'Wired')}</button>
                <button type="button" data-devfilter="wifi">${t('无线', 'Wi-Fi')}</button>
              </div>
              <div class="seg" id="devSortSeg">
                <button type="button" data-devsort="total" class="active">${t('按总量', 'Total')}</button>
                <button type="button" data-devsort="down">${t('按下行', 'Down')}</button>
                <button type="button" data-devsort="up">${t('按上行', 'Up')}</button>
              </div>
            </div>
          </div>
          <div class="dev-grid-head">
            <span></span>
            <span>${t('终端设备 / IP', 'Device / IP')}</span>
            <span>${t('接入方式', 'Access')}</span>
            <span>${t('周期占比', 'Share')}</span>
            <span>${t('下行 ↓', 'Down ↓')}</span>
            <span>${t('上行 ↑', 'Up ↑')}</span>
            <span>${t('总流量', 'Total')}</span>
          </div>
          <div class="dev-list" id="deviceList"></div>
        </article>

        <article style="--span:5">
          <div class="head">
            <h2>${t('时段规律', 'Hourly Profile')}</h2>
            <small>${t('24 小时活跃分布', '24h activity')}</small>
          </div>
          <div id="sideCardBody" style="display:flex;flex-direction:column;flex:1;"></div>
        </article>

        <article style="--span:7">
          <div class="head">
            <div class="group">
              <h2 id="tableTitle">${t('每日流量明细', 'Breakdown')}</h2>
              <small id="tableCount"></small>
            </div>
            <div class="seg" id="sortSeg">
              <button type="button" data-sort="time" class="active">${t('按时间', 'Time')}</button>
              <button type="button" data-sort="total">${t('按总量', 'Total')}</button>
              <button type="button" data-sort="proxy">${t('按代理', 'Proxy')}</button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead id="tableHead"></thead>
              <tbody id="tableBody"></tbody>
            </table>
          </div>
        </article>
      </section>

      <div class="page-foot">
        <span>Solstice Traffic · ${t('内核级三路精准统计', 'Kernel-accurate 3-bucket monitor')}</span>
        <span id="footUpdated"></span>
      </div>
      <dialog id="drawer"></dialog>
    `;

    const NAS_OUI_RE = /^(?:00:11:32|90:09:D0|24:5E:BE|E8:43:B6|00:08:9B|6C:1F:F7|EC:1A:C3|00:90:A9|00:1A:62|00:14:FD|78:72:64:4)/;
    const SERVER_OUI_RE = /^(?:BC:24:11|00:50:56|00:0C:29|52:54:00|00:15:5D|00:16:3E)/;
    const DEV_WATCH_RE = /(?:^|[-_\s.])(watch|band|garmin|fitbit|amazfit|miband)\b|手表|手环/;
    const DEV_GAME_RE = /ps[345]|playstation|nintendo|xbox|steam-?deck|rog-?ally|legion-?go|(?:^|[-_\s.])ns[-_]|oculus|meta-?quest|vision-?pro|\bpico[34]\b|游戏机|任天堂|掌机/;
    const DEV_SWITCH_WORD_RE = /\bswitch\b/;
    const DEV_NON_GAME_SW_RE = /poe|core|lan|net|cisco|tp-?link|mikrotik|unifi|ubnt|h3c|ruijie|huawei|aruba|netgear|d-?link|zyxel|sg\d|crs\d|usw|sw\d|tuya|aqara|mijia|miio|esp|sonoff|zigbee|light|wall|plug|relay|交换机/;
    const DEV_NAS_RE = /synology|diskstation|rackstation|flashstation|xpenology|\bdsm\b|(?:^|[-_\s.])(?:ds|rs|fs|dva)\d{3,4}[a-z+]*\b|qnap|\bqts\b|quts|(?:^|[-_\s.])(?:ts|tvs|tbs)-?\d{3,4}[a-z0-9-]*\b|fnos|fnnas|feiniu|trim-?nas|ugreen|ugos|ugnas|(?:^|[-_\s.])(?:dxp|dx|dh)\d{4}[a-z+]*\b|zspace|(?:^|[-_\s.])(?:z[24]pro|z[24]s|z423|q2c|t2s)\b|terramaster|\btnas\b|(?:^|[-_\s.])f[24568]-?\d{3}\b|asustor|(?:^|[-_\s.])as\d{4}[a-z]*\b|truenas|freenas|unraid|openmediavault|\bomv\b|rockstor|xigmanas|hexos|zimaos|zimacube|zimaboard|casaos|mycloud|wdmycloud|linkstation|terastation|readynas|drobo|thecus|hikstorage|hiknas|lenovonas|shiguangwu|(?:^|[-_\s.])nas\d*(?:$|[-_\s.])|(?:home|my|mini|diy|black|wd)nas\d*\b|群晖|黑群|威联通|极空间|绿联|飞牛|铁威马|爱速特|海康存储|联想个人云|拾光坞|私有云|家庭存储|个人云/;
    const DEV_NET_SW_RE = /(?:^|[-_\s.])(switch|sw-?\d+|usw|crs\d+|css\d+|sg\d{3,4}|tl-sg|gs\d{3,4}|poe-?sw)[a-z0-9-]*\b|交换机/;
    const DEV_SMART_SW_EXCL_RE = /tuya|aqara|mijia|miio|esp|sonoff|zigbee|wall|light/;
    const DEV_ROUTER_RE = /openwrt|immortalwrt|istoreos|ikuai|routeros|mikrotik|unifi|ubnt|\buap\b|u6-|u7-|merlin|asuswrt|padavan|opnsense|pfsense|vyos|\bros\b|mesh|deco|orbi|velop|eero|tplink|tp-?link|ruijie|reyee|h3c|gl-?inet|router|gateway|旁路由|路由|网关|(?:^|[-_\s.])ap[-_\d]/;
    const DEV_SERVER_RE = /(?:^|[-_\s.])(pve|proxmox|esxi|vmware|vcenter|hyperv|server|srv|node\d*|k8s|k3s|docker|portainer|homelab|homeassistant|hass|hassio|ubuntu-?ser|ubuntu-?srv|debian|centos|rocky|alma|alpine|nixos|freebsd|armbian|raspi|raspberrypi|orangepi|nanopi)(?:$|[-_\s.\d])|服务器|宿主机|虚拟机/;
    const DEV_PRINTER_RE = /printer|print|epson|canon|brother|hp-?laser|laserjet|deskjet|officejet|envy-?\d|pantum|xerox|ricoh|kyocera|lexmark|打印/;
    const DEV_CAMERA_RE = /(?:^|[-_\s.])(cam|camera|ipc|ipcam|nvr|dvr|cctv|doorbell|ring|nest-?cam|wyze|reolink|ezviz|imou|hikvision|dahua|uniview|tapo-?c|chuangmi|mijia-?cam)\b|camera|webcam|摄像|监控|门铃/;
    const DEV_SPEAKER_RE = /homepod|sonos|echo|alexa|speaker|soundbar|bose|harman|marshall|jbl|xiaoai|tmall-?genie|xiaodu|音箱|音响|小爱|天猫精灵|小度/;
    const DEV_TV_RE = /apple-?\s*tv|(?:^|[-_\s.])tv(?:$|[-_\s.\d])|smarttv|bravia|webos|tizen|hisense|tcl|shield|chromecast|firetv|roku|zidoo|kodi|mi-?box|xiaomi-?tv|xgimi|jmgo|dangbei|projector|电视|投影|盒子|机顶盒|芝杜|极米|坚果|当贝/;
    const DEV_IOT_RE = /esp[0-9]|espressif|tuya|mijia|miio|aqara|yeelight|yeelink|lumi|sonoff|shelly|zigbee|matter|homekit|\bhue\b|smart|plug|bulb|lamp|(?:^|[-_\s.])light|ceiling|switch|relay|sensor|thermostat|aircon|(?:^|[-_\s.])ac-|fridge|washer|dryer|dishwasher|cooker|kettle|purifier|humidifier|(?:^|[-_\s.])fan\b|curtain|(?:^|[-_\s.])lock\b|vacuum|roborock|dreame|ecovacs|narwal|haier|midea|gree|\baux\b|panasonic|\biot\b|家电|空调|冰箱|洗衣机|烘干|电饭煲|扫地|净水|加湿|净化|窗帘|门锁|灯|插座|开关/;
    const DEV_TABLET_RE = /ipad|matepad|galaxy-?tab|mipad|redmipad|xiaoxin-?pad|tablet|\bpad\b|kindle|boox|remarkable|平板/;
    const DEV_LAPTOP_RE = /macbook|matebook|magicbook|thinkpad|ideapad|thinkbook|surface|zenbook|vivobook|probook|elitebook|latitude|inspiron|\bxps\b|gram\d*|yoga|legion|rog-?zephyrus|alienware|razer-?blade|chromebook|laptop|notebook|ultrabook|笔记本/;
    const DEV_DESKTOP_RE = /imac|mac-?mini|mac-?studio|mac-?pro|desktop|workstation|\bpc\b|win\d|windows|ubuntu|fedora|arch|nuc\d*|beelink|minisforum|optiplex|thinkcentre|台式|电脑|工作站|工作台/;
    const DEV_PHONE_RE = /iphone|android|pixel|redmi|xiaomi|(?:^|[-_\s.])mi[-_\d]|poco|huawei|honor|oppo|vivo|iqoo|realme|oneplus|galaxy|sm-[gsafmn]|nothing-?phone|xperia|meizu|nubia|moto|phone|mobile|手机/;
    const deviceKind = (d) => {
      const name = String(d?.name || '').toLowerCase();
      const mac = String(d?.mac || '').trim().toUpperCase().replace(/-/g, ':');
      if (DEV_WATCH_RE.test(name)) return 'watch';
      if (DEV_GAME_RE.test(name)) return 'game';
      if (DEV_SWITCH_WORD_RE.test(name) && !DEV_NON_GAME_SW_RE.test(name)) return 'game';
      if (NAS_OUI_RE.test(mac) || DEV_NAS_RE.test(name)) return 'nas';
      if (DEV_NET_SW_RE.test(name) && !DEV_SMART_SW_EXCL_RE.test(name)) return 'switch';
      if (DEV_ROUTER_RE.test(name)) return 'router';
      if (DEV_SERVER_RE.test(name) || SERVER_OUI_RE.test(mac)) return 'server';
      if (DEV_PRINTER_RE.test(name)) return 'printer';
      if (DEV_CAMERA_RE.test(name)) return 'camera';
      if (DEV_SPEAKER_RE.test(name)) return 'speaker';
      if (DEV_TV_RE.test(name)) return 'tv';
      if (DEV_IOT_RE.test(name)) return 'iot';
      if (DEV_TABLET_RE.test(name)) return 'tablet';
      if (DEV_LAPTOP_RE.test(name)) return 'laptop';
      if (DEV_DESKTOP_RE.test(name)) return 'desktop';
      if (DEV_PHONE_RE.test(name)) return 'phone';
      return 'generic';
    };
    const hwDeviceSvg = (kind) => {
      if (kind === 'game') {
        return '<svg class="sil-ico" viewBox="0 0 34 26" width="30" height="23" aria-hidden="true">'
          + '<path d="M9.5 6.5h15c3.4 0 5.6 2.8 6.4 8.5.4 3.1-1.3 5.5-3.8 5.5-1.5 0-2.6-.9-3.9-2.5-.8-1-1.6-1.4-2.8-1.4h-6.8c-1.2 0-2 .4-2.8 1.4-1.3 1.6-2.4 2.5-3.9 2.5-2.5 0-4.2-2.4-3.8-5.5.8-5.7 3-8.5 6.4-8.5Z" class="m-body"/>'
          + '<rect x="7.5" y="9" width="19" height="6.2" rx="3.1" class="m-glass"/>'
          + '<path d="M11.6 10.4v3.4M9.9 12.1h3.4" stroke="#60a5fa" stroke-width="1.5" stroke-linecap="round"/>'
          + '<circle cx="22.8" cy="11.1" r="1.15" fill="#fb7185"/>'
          + '<circle cx="24.6" cy="12.9" r="1.15" fill="#34d399"/>'
          + '<circle cx="21" cy="12.9" r="1.15" fill="#fbbf24"/>'
          + '<circle cx="22.8" cy="14.4" r="1.15" fill="#38bdf8"/></svg>';
      }
      if (kind === 'watch') {
        return '<svg class="sil-ico" viewBox="0 0 24 32" width="22" height="29" aria-hidden="true">'
          + '<rect x="7.5" y="1.5" width="9" height="6" rx="2" class="m-body"/>'
          + '<rect x="7.5" y="24.5" width="9" height="6" rx="2" class="m-body"/>'
          + '<rect x="4" y="6.5" width="16" height="19" rx="4.6" class="m-body"/>'
          + '<rect x="6.2" y="8.8" width="11.6" height="14.4" rx="2.8" class="m-glass"/>'
          + '<rect x="20.4" y="12.2" width="1.8" height="4.4" rx=".8" fill="#e5be67"/>'
          + '<path d="M12 12.6v3.6l2.6 1.4" stroke="#34d399" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>'
          + '<circle cx="12" cy="16.2" r="1.1" fill="#38bdf8"/></svg>';
      }
      if (kind === 'phone') {
        return '<svg class="sil-ico" viewBox="0 0 22 30" width="20" height="28" aria-hidden="true">'
          + '<rect x="3" y="2" width="16" height="26" rx="4" class="m-body"/>'
          + '<rect x="5" y="4.4" width="12" height="21.2" rx="2.2" class="m-glass"/>'
          + '<rect x="8.8" y="5.8" width="4.4" height="1.3" rx=".65" fill="#64748b"/>'
          + '<path d="M7.5 12h7M7.5 15h4.5" stroke="#60a5fa" stroke-width="1.4" stroke-linecap="round" opacity=".85"/>'
          + '<rect x="8.5" y="23.4" width="5" height="1" rx=".5" fill="#94a3b8"/></svg>';
      }
      if (kind === 'tablet') {
        return '<svg class="sil-ico" viewBox="0 0 32 26" width="29" height="24" aria-hidden="true">'
          + '<rect x="2.5" y="3" width="27" height="20" rx="3.8" class="m-body"/>'
          + '<rect x="5" y="5.4" width="22" height="15.2" rx="2" class="m-glass"/>'
          + '<path d="M8.5 10.5h9M8.5 14h6" stroke="#38bdf8" stroke-width="1.5" stroke-linecap="round" opacity=".9"/>'
          + '<circle cx="25.2" cy="13" r="1" fill="#94a3b8"/></svg>';
      }
      if (kind === 'nas') {
        return '<svg class="sil-ico" viewBox="0 0 30 30" width="28" height="28" aria-hidden="true">'
          + '<rect x="5" y="26.2" width="4" height="2" rx=".8" class="m-cut"/>'
          + '<rect x="21" y="26.2" width="4" height="2" rx=".8" class="m-cut"/>'
          + '<rect x="2.5" y="2.5" width="25" height="24.2" rx="3.8" class="m-body"/>'
          + '<rect x="5.4" y="5.4" width="5.2" height="15.2" rx="1.4" class="m-glass"/>'
          + '<rect x="12.4" y="5.4" width="5.2" height="15.2" rx="1.4" class="m-glass"/>'
          + '<rect x="19.4" y="5.4" width="5.2" height="15.2" rx="1.4" class="m-glass"/>'
          + '<path d="M6.8 8.3h2.4M13.8 8.3h2.4M20.8 8.3h2.4" stroke="#e5be67" stroke-width="1.35" stroke-linecap="round"/>'
          + '<path d="M6.8 11.1h2.4M13.8 11.1h2.4M20.8 11.1h2.4" stroke="#64748b" stroke-width="1.1" stroke-linecap="round" opacity=".75"/>'
          + '<circle cx="8" cy="18.3" r="1.05" fill="#34d399"/>'
          + '<circle cx="15" cy="18.3" r="1.05" fill="#34d399"/>'
          + '<circle cx="22" cy="18.3" r="1.05" fill="#fbbf24"/>'
          + '<circle cx="23.2" cy="23.7" r="1.3" fill="#38bdf8"/>'
          + '<rect x="5.6" y="23" width="6.2" height="1.4" rx=".7" class="m-cut"/></svg>';
      }
      if (kind === 'server') {
        return '<svg class="sil-ico" viewBox="0 0 28 32" width="25" height="29" aria-hidden="true">'
          + '<rect x="3.5" y="2" width="21" height="28" rx="3.4" class="m-body"/>'
          + '<rect x="6" y="4.8" width="16" height="5.6" rx="1.5" class="m-glass"/>'
          + '<rect x="6" y="12.2" width="16" height="5.6" rx="1.5" class="m-glass"/>'
          + '<rect x="6" y="19.6" width="16" height="5.6" rx="1.5" class="m-glass"/>'
          + '<path d="M8.4 7.6h6.2M8.4 15h6.2M8.4 22.4h6.2" stroke="#60a5fa" stroke-width="1.4" stroke-linecap="round"/>'
          + '<circle cx="19.2" cy="7.6" r="1.2" fill="#34d399"/>'
          + '<circle cx="19.2" cy="15" r="1.2" fill="#38bdf8"/>'
          + '<circle cx="19.2" cy="22.4" r="1.2" fill="#fbbf24"/>'
          + '<path d="M9.5 27.6h9" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round" opacity=".75"/></svg>';
      }
      if (kind === 'router') {
        return '<svg class="sil-ico" viewBox="0 0 34 30" width="30" height="26" aria-hidden="true">'
          + '<path d="M10.2 14.2 8 4.8M23.8 14.2 26 4.8" class="m-stroke" stroke-width="2.1" stroke-linecap="round"/>'
          + '<circle cx="8" cy="4.4" r="1.35" fill="#38bdf8"/>'
          + '<circle cx="26" cy="4.4" r="1.35" fill="#38bdf8"/>'
          + '<path d="M13.6 8.2a5.2 5.2 0 0 1 6.8 0" fill="none" stroke="#60a5fa" stroke-width="1.4" stroke-linecap="round" opacity=".9"/>'
          + '<path d="M15.4 10.6a2.6 2.6 0 0 1 3.2 0" fill="none" stroke="#34d399" stroke-width="1.35" stroke-linecap="round"/>'
          + '<rect x="3" y="13.8" width="28" height="11.4" rx="3.4" class="m-body"/>'
          + '<rect x="6" y="16.8" width="22" height="5.4" rx="1.8" class="m-glass"/>'
          + '<circle cx="9.5" cy="19.5" r="1.35" fill="#34d399"/>'
          + '<circle cx="13.8" cy="19.5" r="1.35" fill="#38bdf8"/>'
          + '<circle cx="18.1" cy="19.5" r="1.35" fill="#38bdf8"/>'
          + '<circle cx="22.4" cy="19.5" r="1.35" fill="#fbbf24"/></svg>';
      }
      if (kind === 'switch') {
        return '<svg class="sil-ico" viewBox="0 0 34 30" width="30" height="26" aria-hidden="true">'
          + '<path d="M8 7.4h16.5m0 0-2.8-2.6m2.8 2.6-2.8 2.6" fill="none" stroke="#38bdf8" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>'
          + '<path d="M26 12.6H9.5m0 0 2.8-2.6m-2.8 2.6 2.8 2.6" fill="none" stroke="#60a5fa" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>'
          + '<rect x="2.5" y="17.4" width="29" height="9.4" rx="3" class="m-body"/>'
          + '<rect x="5.4" y="20" width="23.2" height="4.4" rx="1.4" class="m-glass"/>'
          + '<rect x="7.4" y="21.1" width="3.2" height="2.2" rx=".7" fill="#34d399"/>'
          + '<rect x="12.2" y="21.1" width="3.2" height="2.2" rx=".7" fill="#34d399"/>'
          + '<rect x="17" y="21.1" width="3.2" height="2.2" rx=".7" fill="#fbbf24"/>'
          + '<rect x="21.8" y="21.1" width="3.2" height="2.2" rx=".7" fill="#64748b"/></svg>';
      }
      if (kind === 'speaker') {
        return '<svg class="sil-ico" viewBox="0 0 26 30" width="24" height="28" aria-hidden="true">'
          + '<rect x="4.5" y="2.8" width="17" height="24.4" rx="6.2" class="m-body"/>'
          + '<ellipse cx="13" cy="6.4" rx="4.6" ry="1.45" fill="none" stroke="#38bdf8" stroke-width="1.35"/>'
          + '<rect x="7" y="10" width="12" height="14.4" rx="3.8" class="m-glass"/>'
          + '<circle cx="13" cy="18.6" r="3.4" fill="none" stroke="#a78bfa" stroke-width="1.45"/>'
          + '<circle cx="13" cy="18.6" r="1.2" fill="#e5be67"/>'
          + '<circle cx="13" cy="12.7" r="1.25" fill="#60a5fa"/></svg>';
      }
      if (kind === 'camera') {
        return '<svg class="sil-ico" viewBox="0 0 30 30" width="27" height="27" aria-hidden="true">'
          + '<path d="M12.2 19.6h5.6l1.2 4.2h-8z" class="m-body"/>'
          + '<rect x="7.5" y="23.4" width="15" height="3.2" rx="1.6" class="m-body"/>'
          + '<circle cx="15" cy="12" r="8.6" class="m-body"/>'
          + '<circle cx="15" cy="12" r="5.3" class="m-glass"/>'
          + '<circle cx="15" cy="12" r="2.2" fill="none" stroke="#38bdf8" stroke-width="1.4"/>'
          + '<circle cx="13.9" cy="10.9" r=".95" fill="#e0f2fe"/>'
          + '<circle cx="20.4" cy="7.6" r="1.25" fill="#fb7185"/></svg>';
      }
      if (kind === 'printer') {
        return '<svg class="sil-ico" viewBox="0 0 32 30" width="29" height="27" aria-hidden="true">'
          + '<rect x="9" y="3" width="14" height="7" rx="1.5" class="m-paper"/>'
          + '<rect x="3" y="9" width="26" height="12" rx="3.2" class="m-body"/>'
          + '<rect x="6.5" y="15.2" width="19" height="3.4" rx="1.2" class="m-glass"/>'
          + '<circle cx="24.2" cy="12.2" r="1.25" fill="#34d399"/>'
          + '<circle cx="20.6" cy="12.2" r="1.1" fill="#fbbf24"/>'
          + '<rect x="9" y="17" width="14" height="9.8" rx="1.5" class="m-paper"/>'
          + '<path d="M12 20.4h8M12 23.2h5.4" class="m-ink-line" stroke-width="1.45" stroke-linecap="round"/></svg>';
      }
      if (kind === 'tv') {
        return '<svg class="sil-ico" viewBox="0 0 32 30" width="28" height="26" aria-hidden="true">'
          + '<rect x="3" y="4.5" width="26" height="16.5" rx="3" class="m-body"/>'
          + '<rect x="5.5" y="7" width="21" height="11.5" rx="1.4" class="m-glass"/>'
          + '<polygon points="14,10.2 19.2,12.8 14,15.4" fill="#a78bfa"/>'
          + '<path d="M11 24.5h10M16 21v3.5" class="m-stroke" stroke-width="2" stroke-linecap="round"/></svg>';
      }
      if (kind === 'iot') {
        return '<svg class="sil-ico" viewBox="0 0 32 30" width="28" height="26" aria-hidden="true">'
          + '<path d="M5 13.8 16 4.5l11 9.3V24a2.5 2.5 0 0 1-2.5 2.5h-17A2.5 2.5 0 0 1 5 24V13.8Z" class="m-body"/>'
          + '<rect x="9.5" y="13.5" width="13" height="9.5" rx="2.4" class="m-glass"/>'
          + '<path d="M13.2 17.6a3.8 3.8 0 0 1 5.6 0" fill="none" stroke="#34d399" stroke-width="1.6" stroke-linecap="round"/>'
          + '<circle cx="16" cy="20.4" r="1.4" fill="#38bdf8"/></svg>';
      }
      if (kind === 'desktop') {
        return '<svg class="sil-ico" viewBox="0 0 34 30" width="30" height="26" aria-hidden="true">'
          + '<path d="M12.2 19.8v4.6M7.8 24.8h8.8" class="m-stroke" stroke-width="1.9" stroke-linecap="round"/>'
          + '<rect x="2" y="4.5" width="20.5" height="15.2" rx="2.6" class="m-body"/>'
          + '<rect x="4.3" y="6.8" width="15.9" height="10.6" rx="1.3" class="m-glass"/>'
          + '<path d="M7 10.6h6.8M7 13.4h4.2" stroke="#60a5fa" stroke-width="1.45" stroke-linecap="round"/>'
          + '<rect x="24.5" y="6" width="7.5" height="19" rx="2.1" class="m-body"/>'
          + '<rect x="26.4" y="8.5" width="3.7" height="9.2" rx="1" class="m-glass"/>'
          + '<path d="M27.4 11h1.7M27.4 13.4h1.7" stroke="#e5be67" stroke-width="1.15" stroke-linecap="round"/>'
          + '<circle cx="28.25" cy="21.6" r="1.25" fill="#34d399"/></svg>';
      }
      if (kind === 'laptop') {
        return '<svg class="sil-ico" viewBox="0 0 34 30" width="30" height="26" aria-hidden="true">'
          + '<rect x="4" y="4" width="26" height="17" rx="3" class="m-body"/>'
          + '<rect x="6.5" y="6.5" width="21" height="12" rx="1.5" class="m-glass"/>'
          + '<path d="M9.5 11.2h8.5M9.5 14.2h5.2" stroke="#38bdf8" stroke-width="1.5" stroke-linecap="round" opacity=".9"/>'
          + '<path d="M2 23.2h30a1.2 1.2 0 0 1-1.2 1.8H3.2A1.2 1.2 0 0 1 2 23.2Z" class="m-body"/>'
          + '<rect x="13.5" y="22.8" width="7" height="1.2" rx=".6" class="m-cut"/>'
          + '<circle cx="27.5" cy="19.2" r="1" fill="#34d399"/></svg>';
      }
      return '<svg class="sil-ico" viewBox="0 0 28 28" width="26" height="26" aria-hidden="true">'
        + '<path d="M14 2.5v3M14 22.5v3M2.5 14h3M22.5 14h3" class="m-stroke" stroke-width="1.65" stroke-linecap="round"/>'
        + '<rect x="5" y="5" width="18" height="18" rx="4.8" class="m-body"/>'
        + '<rect x="8.2" y="8.2" width="11.6" height="11.6" rx="2.8" class="m-glass"/>'
        + '<circle cx="14" cy="14" r="2.7" fill="none" stroke="#60a5fa" stroke-width="1.55"/>'
        + '<circle cx="14" cy="14" r="1.15" fill="#34d399"/></svg>';
    };

    let cachedDevList = [];
    let cachedDevRangeName = '';
    function renderDevices(rowsOpt) {
      const rows = rowsOpt || getRows();
      const activeKeys = new Set(rows.map((r) => r.rawKey));
      cachedDevRangeName = state.range === '12m'
        ? t('近 31 天（设备明细）', 'Last 31d (devices)')
        : { '24h': t('近 24 小时', '24h'), '7d': t('近 7 天', '7d'), '30d': t('近 30 天', '30d') }[state.range];
      cachedDevList = (state.db?.devices || []).map((d) => {
        const map = state.range === '24h' ? d.hours || {} : d.days || {};
        let down = 0, up = 0;
        for (const [k, pair] of Object.entries(map)) {
          if (state.range === '12m' || activeKeys.has(k)) {
            down += Number(pair[0]) || 0;
            up += Number(pair[1]) || 0;
          }
        }
        return { ...d, down, up, total: down + up };
      });
      const devSumTotal = cachedDevList.reduce((s, d) => s + d.total, 0);
      const q = state.devQuery.trim().toLowerCase();
      const filtered = cachedDevList
        .filter((d) => state.devFilter === 'all' || d.kind === state.devFilter)
        .filter((d) => !q || `${d.name} ${d.ip} ${d.mac} ${d.iface}`.toLowerCase().includes(q))
        .sort((a, b) => b[state.devSort] - a[state.devSort]);
      const maxDev = Math.max(1, ...filtered.map((d) => d.total));

      $('#devSummaryTag').textContent = `${cachedDevRangeName} · ${filtered.length} ${t('台设备 · 内核 nftables 双栈统计', 'devices · kernel nftables')}`;
      $('#deviceList').innerHTML = filtered.length
        ? filtered
            .map((d) => {
              const share = devSumTotal > 0 ? (d.total / devSumTotal) * 100 : 0;
              const barW = (d.total / maxDev) * 100;
              return `<div class="dev-row" data-dev-ip="${esc(d.ip)}">
                <span class="ico hw-slot">${hwDeviceSvg(deviceKind(d))}</span>
                <div class="dev-meta"><b>${esc(d.name || d.ip)}</b><small>${esc(d.ip)}${d.mac ? ' · ' + esc(d.mac) : ''}</small></div>
                <div class="hide-sm"><span class="dev-badge ${d.online ? 'online' : ''}">${d.online ? '<i class="dot"></i>' : ''}${esc(d.iface || 'LAN')}</span></div>
                <div class="dev-share hide-sm">
                  <div class="dev-share-top"><span>${t('占比 ', '')}${share.toFixed(1)}%</span><span>${d.online ? t('在线', 'Online') : t('离线', 'Off')}</span></div>
                  <div class="track"><i style="width:${barW.toFixed(1)}%;background:${d.kind === 'wifi' ? 'var(--teal)' : 'var(--blue-fill)'}"></i></div>
                </div>
                <div class="num hide-sm">${fmtBytes(d.down)}</div>
                <div class="num hide-sm">${fmtBytes(d.up)}</div>
                <div class="num"><b>${fmtBytes(d.total)}</b><small style="display:block;font-size:11px;color:var(--sub)">↓${fmtBytes(d.down)}</small></div>
              </div>`;
            })
            .join('')
        : `<div style="padding:22px;text-align:center;color:var(--sub);font-size:13px;">${t('正在积累局域网终端流量数据…', 'Collecting LAN device traffic…')}</div>`;

      $('#deviceList').querySelectorAll('.dev-row').forEach((el) => {
        el.onclick = () => {
          const d = filtered.find((x) => x.ip === el.dataset.devIp);
          if (!d) return;
          const share = devSumTotal > 0 ? (d.total / devSumTotal) * 100 : 0;
          const dEntries = Object.entries(d.days || {}).sort((a, b) => a[0].localeCompare(b[0])).slice(-7);
          const mMax = Math.max(1, ...dEntries.map(([, p]) => (p[0] || 0) + (p[1] || 0)));
          openDrawer(d.name || d.ip, `
            <div style="display:grid;gap:12px;margin-top:10px;">
              <div class="drawer-dev-hero">
                <span class="ico hw-slot">${hwDeviceSvg(deviceKind(d))}</span>
                <div class="dev-meta"><b>${esc(d.name || d.ip)}</b><small>${esc(d.ip)}${d.mac ? ' · ' + esc(d.mac) : ''}</small></div>
                <span class="dev-badge ${d.online ? 'online' : ''}">${d.online ? '<i class="dot"></i>' : ''}${esc(d.iface || 'LAN')}</span>
              </div>
              <div class="insight-grid">
                <div class="insight-box"><small>${esc(cachedDevRangeName)}${t('总流量', ' Total')}</small><b>${fmtBytes(d.total)}</b><small>${t('占比 ', '')}${share.toFixed(1)}%</small></div>
                <div class="insight-box"><small>${t('下行 / 上行', 'Down / Up')}</small><b>↓ ${fmtBytes(d.down)}</b><small>↑ ${fmtBytes(d.up)}</small></div>
              </div>
              <div style="padding:12px;border-radius:14px;background:var(--soft);display:grid;gap:8px;font-size:12.5px;">
                <div class="row"><small>IP</small><b>${esc(d.ip)}</b></div>
                <div class="row"><small>MAC</small><b>${esc(d.mac || '—')}</b></div>
                <div class="row"><small>${t('接入方式', 'Access')}</small><b>${esc(d.iface || 'LAN')} · ${d.online ? t('在线', 'Online') : t('离线', 'Offline')}</b></div>
              </div>
              ${
                dEntries.length
                  ? `<div>
                      <div class="row" style="margin-bottom:8px;"><b>${t('近 7 日趋势', 'Recent Daily Trend')}</b><small>${t('按内核 IP 统计', 'Kernel IP counter')}</small></div>
                      <div style="display:grid;grid-template-columns:repeat(${dEntries.length},1fr);align-items:end;gap:6px;height:110px;padding:8px;border-radius:12px;background:var(--soft);">
                        ${dEntries
                          .map(([k, p]) => {
                            const v = (p[0] || 0) + (p[1] || 0);
                            return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:4px;">
                              <small style="font-size:10px;">${fmtBytes(v)}</small>
                              <div style="width:100%;height:${Math.max(8, (v / mMax) * 66).toFixed(0)}px;border-radius:5px;background:var(--blue-fill);opacity:.88"></div>
                              <small style="font-size:10px;">${esc(k.slice(-2))}</small>
                            </div>`;
                          })
                          .join('')}
                      </div>
                    </div>`
                  : ''
              }
            </div>`);
        };
      });
      return cachedDevList;
    }

    function renderAll() {
      const rows = getRows();
      const sum = rows.reduce(
        (a, r) => {
          a.total += r.total; a.down += r.down; a.up += r.up;
          a.kDirect += r.kDirect; a.mDirect += r.mDirect;
          a.direct += r.direct; a.proxy += r.proxy; a.other += r.other;
          return a;
        },
        { total: 0, down: 0, up: 0, kDirect: 0, mDirect: 0, direct: 0, proxy: 0, other: 0 },
      );

      const peakRow = rows.length ? rows.reduce((a, b) => (b.total > a.total ? b : a), rows[0]) : { label: '—', total: 0 };
      const avgVal = rows.length ? sum.total / rows.length : 0;
      const rangeName = { '24h': t('近 24 小时', '24h'), '7d': t('近 7 天', '7d'), '30d': t('近 30 天', '30d'), '12m': t('近 12 个月', '12m') }[state.range];
      const unitPer = { '24h': t('/时', '/h'), '7d': t('/天', '/d'), '30d': t('/天', '/d'), '12m': t('/月', '/mo') }[state.range];

      // 1. Summary Bar
      const statusBadge = !state.db
        ? `<span class="delta-pill" style="background:var(--amber-soft, rgba(245,158,11,.15));color:var(--warn, #d97706)">${t('等待采样…', 'Waiting for data…')}</span>`
        : state.db.flow_offloading
          ? `<span class="delta-pill" style="background:var(--amber-soft, rgba(245,158,11,.15));color:var(--warn, #d97706)" title="${t('已开启防火墙软件/硬件分载，转发流量会绕过 nftables 统计', 'Flow offloading bypasses kernel nftables counters')}">${t('已开分载', 'Offload On')}</span>`
          : `<span class="delta-pill">${t('100% 精确', 'Exact')}</span>`;
      $('#summaryBar').innerHTML = `
        <div class="sum-cell">
          <small>${rangeName}${t('总流量', ' Total')} ${statusBadge}</small>
          <strong>${state.db ? fmtBytes(sum.total) : '—'}</strong>
          <span class="sub-line">${state.db ? `↓ ${fmtBytes(sum.down)} · ↑ ${fmtBytes(sum.up)}` : t('请确认 solstice-traffic 服务已启动并运行 rpcd restart', 'Ensure solstice-traffic is running & rpcd restarted')}</span>
        </div>
        <div class="sum-cell">
          <small><i class="dot" style="color:${COLORS.direct}"></i>${t('普通直连', 'Direct')}</small>
          <strong class="accent-teal">${fmtBytes(sum.direct)}</strong>
          <span class="sub-line">${fmtPct(sum.direct, sum.total)} · ${t('内核绕过', 'Kernel')} ${fmtBytes(sum.kDirect)} + mihomo ${fmtBytes(sum.mDirect)}</span>
        </div>
        <div class="sum-cell">
          <small><i class="dot" style="color:${COLORS.proxy}"></i>${t('mihomo 代理', 'mihomo Proxy')}</small>
          <strong class="accent-blue">${fmtBytes(sum.proxy)}</strong>
          <span class="sub-line">${fmtPct(sum.proxy, sum.total)} · ${t('经节点出站（含封装）', 'Via proxy nodes')}</span>
        </div>
        <div class="sum-cell">
          <small><i class="dot" style="color:${COLORS.other}"></i>${t('其他连接', 'Other')}</small>
          <strong style="color:var(--purple)">${fmtBytes(sum.other)}</strong>
          <span class="sub-line">${fmtPct(sum.other, sum.total)} · WireGuard / ${t('系统控制', 'Control')}</span>
        </div>
        <div class="sum-cell">
          <small>${t('均值与峰值', 'Avg & Peak')}</small>
          <strong>${fmtBytes(avgVal)}<span style="font-size:13px;font-weight:450;color:var(--sub)">${unitPer}</span></strong>
          <span class="sub-line">${t('峰值', 'Peak')} ${esc(peakRow.label)} · ${fmtBytes(peakRow.total)}</span>
        </div>`;

      // 2. Stacked Chart
      $('#chartTitle').textContent = {
        '24h': t('近 24 小时逐时流量趋势', '24-Hour Traffic Trend'),
        '7d': t('近 7 天每日流量趋势', '7-Day Traffic Trend'),
        '30d': t('近 30 天每日流量趋势', '30-Day Traffic Trend'),
        '12m': t('近 12 个月汇总趋势', '12-Month Traffic Trend'),
      }[state.range];

      $('#chartLegend').innerHTML = DEFS.map(
        (d) => `<button type="button" class="legend-btn ${state.hiddenSeries.has(d.key) ? 'muted' : ''}" data-series="${d.key}"><i class="dot" style="color:${d.color}"></i><span>${d.label}</span></button>`,
      ).join('');

      const activeDefs = DEFS.filter((d) => !state.hiddenSeries.has(d.key));
      const wrap = $('#chartWrap');
      const W = Math.max(300, Math.round(wrap.clientWidth || 760));
      const H = Math.max(200, Math.round(wrap.clientHeight || 264));
      const padL = W < 420 ? 50 : 60, padR = 10, padT = 14, padB = 26;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const chartField = (k) => (k === 'direct' ? 'chartDirect' : k === 'proxy' ? 'chartProxy' : 'chartOther');
      const chartPeakRow = rows.length ? rows.reduce((a, b) => (b.chartTotal > a.chartTotal ? b : a), rows[0]) : { label: '—', chartTotal: 0 };
      const maxStack = Math.max(1024, ...rows.map((r) => activeDefs.reduce((s, d) => s + r[chartField(d.key)], 0))) * 1.15;

      let svg = '';
      for (let g = 0; g <= 4; g++) {
        const y = padT + (plotH * g) / 4;
        const val = maxStack * (1 - g / 4);
        svg += `<line class="chart-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" ${g === 4 ? '' : 'stroke-dasharray="3 4"'}/>`;
        svg += `<text class="chart-axis-text" x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end">${fmtBytes(val)}</text>`;
      }

      if (rows.length) {
        const step = plotW / rows.length;
        const barW = Math.max(6, Math.min(32, step * 0.58));
        const labelEvery = rows.length > 20 ? 5 : rows.length > 10 ? 2 : 1;
        rows.forEach((r, idx) => {
          const cx = padL + step * idx + step / 2;
          const bx = cx - barW / 2;
          const selected = state.selectedIdx === idx;
          const dim = state.selectedIdx >= 0 && !selected;
          let yCursor = padT + plotH;
          let segs = '';
          activeDefs.forEach((d, sIdx) => {
            const val = r[chartField(d.key)];
            const h = (val / maxStack) * plotH;
            if (h <= 0.4) return;
            const segH = Math.max(2, h - (sIdx > 0 ? 1.5 : 0));
            const y = yCursor - segH;
            segs += `<rect class="bar-seg" x="${bx.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" rx="${sIdx === activeDefs.length - 1 ? 4.5 : 2}" fill="${d.color}"/>`;
            yCursor = y - 1.5;
          });
          const showLbl = idx === 0 || idx === rows.length - 1 || idx % labelEvery === 0;
          const anchor = idx === rows.length - 1 ? 'end' : idx === 0 ? 'start' : 'middle';
          const lbl = showLbl ? `<text class="chart-axis-text" x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="${anchor}">${esc(r.label)}</text>` : '';
          svg += `<g class="bar-group ${selected ? 'selected' : ''} ${dim ? 'dim' : ''}" data-idx="${idx}"><rect class="bar-hit" x="${(padL + step * idx).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${plotH}" rx="6"/>${segs}${lbl}</g>`;
        });
      }
      const chartEl = $('#mainChart');
      chartEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
      chartEl.innerHTML = svg;

      $('#chartFoot').innerHTML = `<span>${t('当前视图：', 'View: ')}${{ total: t('双向总流量', 'Total'), down: t('仅下行 ↓', 'Download'), up: t('仅上行 ↑', 'Upload') }[state.dir]}</span><span>${t('峰值', 'Peak')} ${esc(chartPeakRow.label)}（${fmtBytes(chartPeakRow.chartTotal)}）</span>`;

      // Hover & click on bars
      const tip = $('#chartTip');
      tip.classList.remove('show');
      chartEl.querySelectorAll('.bar-group').forEach((g) => {
        const idx = Number(g.dataset.idx);
        const r = rows[idx];
        g.addEventListener('pointerenter', () => {
          const rect = g.getBoundingClientRect();
          const wRect = wrap.getBoundingClientRect();
          tip.innerHTML = `
            <div class="tip-date"><span>${esc(r.rawKey)}</span><span>${fmtBytes(r.chartTotal)}</span></div>
            ${DEFS.map((d) => `<div class="tip-row"><span><i class="dot" style="color:${d.color}"></i> ${d.label}</span><b>${fmtBytes(r[chartField(d.key)])} (${fmtPct(r[chartField(d.key)], r.chartTotal)})</b></div>`).join('')}
            <div class="tip-sep"></div>
            <div class="tip-row"><span>${t('下行 / 上行', 'Down / Up')}</span><b>↓ ${fmtBytes(r.down)} · ↑ ${fmtBytes(r.up)}</b></div>`;
          const tipW = Math.max(196, tip.offsetWidth || 220);
          tip.style.left = Math.max(8, Math.min(wRect.width - tipW - 8, rect.left - wRect.left + rect.width / 2 - tipW / 2)) + 'px';
          tip.classList.add('show');
        });
        g.addEventListener('click', () => {
          state.selectedIdx = state.selectedIdx === idx ? -1 : idx;
          renderAll();
        });
      });
      wrap.onpointerleave = () => tip.classList.remove('show');

      // 3. Donut Card
      const R = 48, C = 2 * Math.PI * R;
      let offset = 0;
      const rings = DEFS.map((d) => {
        const frac = sum.total > 0 ? sum[d.key] / sum.total : 0;
        if (frac <= 0) return '';
        const len = Math.max(1, frac * C - 3);
        const seg = `<circle cx="62" cy="62" r="${R}" fill="none" stroke="${d.color}" stroke-width="13" stroke-linecap="round" stroke-dasharray="${len.toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 62 62)"/>`;
        offset += frac * C;
        return seg;
      }).join('');

      $('#donutCard').innerHTML = `
        <div class="donut-hero">
          <div class="donut-box">
            <svg width="124" height="124" viewBox="0 0 124 124">
              <circle cx="62" cy="62" r="${R}" fill="none" stroke="var(--soft)" stroke-width="13"/>
              ${rings}
            </svg>
            <div class="donut-center"><b>${fmtPct(sum.proxy, sum.total)}</b><small>${t('代理占比', 'Proxy')}</small></div>
          </div>
          <div class="donut-summary">
            <div class="big">${rangeName}${t('累计 ', ' Total ')}${fmtBytes(sum.total)}</div>
            <p>${t('内核绕过直连 ', 'Kernel bypass ')}<b>${fmtPct(sum.kDirect, sum.total)}</b>，${t('mihomo 代理实耗 ', 'proxy ')}<b>${fmtBytes(sum.proxy)}</b>。</p>
          </div>
        </div>
        <div class="split-list">
          ${DEFS.map((d) => {
            const val = sum[d.key];
            const pct = sum.total > 0 ? (val / sum.total) * 100 : 0;
            return `<div class="split-row">
              <div class="split-row-top"><span class="split-name"><i class="dot" style="color:${d.color}"></i>${d.label}</span><span class="split-val"><b>${fmtBytes(val)}</b><small>${pct.toFixed(1)}%</small></span></div>
              <div class="track"><i style="width:${pct.toFixed(1)}%;background:${d.color}"></i></div>
              <small>${d.desc}</small>
            </div>`;
          }).join('')}
        </div>
        <div class="engine-note"><span><b>${t('内核级统计', 'Kernel nftables')}</b> · ${t('重启不丢数据', 'Persistent')}</span><span>${t('写盘 < 5 MB/天', '< 5 MB/day')}</span></div>`;

      // 4. Per-Device Table (isolated renderer so search/filter never rebuilds charts)
      const devList = renderDevices(rows);

      // 5. Hourly Profile Card
      const hAvg = state.db?.hourly_avg || Array(24).fill(0);
      const maxH = Math.max(1, ...hAvg);
      const peakHour = hAvg.reduce((best, v, i) => (v > hAvg[best] ? i : best), 0);
      $('#sideCardBody').innerHTML = `
        <div class="hour-bars">
          ${hAvg
            .map((v, h) => {
              const pct = Math.max(8, (v / maxH) * 100);
              return `<div class="hour-col" title="${String(h).padStart(2, '0')}:00 · ${fmtBytes(v)}"><div class="hour-bar" style="height:${pct.toFixed(1)}%;background:${h === peakHour ? 'var(--blue-fill)' : 'var(--teal)'};opacity:${h === peakHour ? '0.95' : '0.62'}"></div></div>`;
            })
            .join('')}
        </div>
        <div class="hour-axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div>
        <div class="insight-grid">
          <div class="insight-box"><small>${t('最活跃时段', 'Peak Hour')}</small><b>${String(peakHour).padStart(2, '0')}:00</b><small>${t('均 ', 'Avg ')}${fmtBytes(hAvg[peakHour])}</small></div>
          <div class="insight-box"><small>${t('上下行比例', 'Down : Up')}</small><b>${sum.up > 0 ? (sum.down / sum.up).toFixed(1) + ' : 1' : '—'}</b><small>↓ ${fmtPct(sum.down, sum.down + sum.up)}</small></div>
          <div class="insight-box"><small>${t('实时估算速率', 'Recent Rate')}</small><b>${fmtBytes(state.db?.live?.down_bps || 0)}/s</b><small>↑ ${fmtBytes(state.db?.live?.up_bps || 0)}/s</small></div>
          <div class="insight-box"><small>${t('在线终端', 'Active Devices')}</small><b>${devList.filter((d) => d.online).length} / ${devList.length}</b><small>${t('内核实时跟踪', 'Kernel tracked')}</small></div>
        </div>`;

      // 6. Breakdown Table
      $('#tableTitle').textContent = { '24h': t('逐时流量明细', 'Hourly'), '7d': t('每日流量明细', 'Daily'), '30d': t('近 30 天每日明细', '30-Day Breakdown'), '12m': t('月度汇总明细', 'Monthly') }[state.range];
      $('#tableCount').textContent = t(`共 ${rows.length} 条记录`, `${rows.length} entries`);
      $('#tableHead').innerHTML = `<tr><th>${t('时段', 'Period')}</th><th>${t('总流量', 'Total')}</th><th>${t('下行 ↓', 'Down ↓')}</th><th>${t('上行 ↑', 'Up ↑')}</th><th>${t('普通直连', 'Direct')}</th><th>${t('mihomo 代理', 'Proxy')}</th><th>${t('其他连接', 'Other')}</th><th>${t('分布', 'Split')}</th></tr>`;

      const indexed = rows.map((r, idx) => ({ r, idx }));
      if (state.sort === 'total') indexed.sort((a, b) => b.r.total - a.r.total);
      else if (state.sort === 'proxy') indexed.sort((a, b) => b.r.proxy - a.r.proxy);
      else indexed.reverse();

      $('#tableBody').innerHTML = indexed.map(({ r, idx }) => {
        const bars = DEFS.map((d) => `<i style="width:${r.total > 0 ? ((r[d.key] / r.total) * 100).toFixed(1) : 0}%;background:${d.color}"></i>`).join('');
        return `<tr class="${state.selectedIdx === idx ? 'active-row' : ''}" data-row-idx="${idx}">
          <td>${esc(r.label)}</td><td><b>${fmtBytes(r.total)}</b></td><td>${fmtBytes(r.down)}</td><td>${fmtBytes(r.up)}</td>
          <td>${fmtBytes(r.direct)}</td><td style="color:var(--blue);font-weight:560">${fmtBytes(r.proxy)}</td><td style="color:var(--purple)">${fmtBytes(r.other)}</td>
          <td><span class="mini-bar">${bars}</span></td>
        </tr>`;
      }).join('');

      const upd = state.db?.updated_at ? new Date(state.db.updated_at * 1000).toLocaleTimeString() : '—';
      $('#footUpdated').textContent = t('最近采样：', 'Last sample: ') + upd;
    }

    // Controls
    const bindSeg = (id, attr, cb) => {
      $(id).addEventListener('click', (e) => {
        const b = e.target.closest('button[data-' + attr + ']');
        if (!b) return;
        $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
        cb(b.dataset[attr]);
      });
    };
    bindSeg('#rangeSeg', 'range', (v) => { state.range = v; state.selectedIdx = -1; renderAll(); });
    bindSeg('#dirSeg', 'dir', (v) => { state.dir = v; renderAll(); });
    bindSeg('#devFilterSeg', 'devfilter', (v) => { state.devFilter = v; renderDevices(); });
    bindSeg('#devSortSeg', 'devsort', (v) => { state.devSort = v; renderDevices(); });
    bindSeg('#sortSeg', 'sort', (v) => { state.sort = v; renderAll(); });

    $('#devSearch').addEventListener('input', (e) => { state.devQuery = e.target.value; renderDevices(); });
    $('#chartLegend').addEventListener('click', (e) => {
      const b = e.target.closest('[data-series]');
      if (!b) return;
      const k = b.dataset.series;
      if (state.hiddenSeries.has(k)) state.hiddenSeries.delete(k);
      else if (state.hiddenSeries.size < DEFS.length - 1) state.hiddenSeries.add(k);
      renderAll();
    });
    $('#tableBody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-row-idx]');
      if (!tr) return;
      const idx = Number(tr.dataset.rowIdx);
      state.selectedIdx = state.selectedIdx === idx ? -1 : idx;
      renderAll();
    });
    $('#drawer').addEventListener('click', (e) => {
      const dlg = $('#drawer');
      if (e.target !== dlg || !dlg.open) return;
      const r = dlg.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDrawer();
    });
    $('#drawer').addEventListener('cancel', (e) => { e.preventDefault(); closeDrawer(); });

    $('#exportBtn').addEventListener('click', () => {
      const rows = getRows();
      const lines = ['period,total_bytes,down_bytes,up_bytes,direct_bytes,kernel_bypass_bytes,mihomo_direct_bytes,mihomo_proxy_bytes,other_bytes'];
      rows.forEach((r) => lines.push([r.rawKey, r.total, r.down, r.up, r.direct, r.kDirect, r.mDirect, r.proxy, r.other].join(',')));
      const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `solstice-traffic-${state.range}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    function renderCodeSpansHtml(text) {
      let out = '';
      const re = /`([^`\n]+)`/g;
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) out += esc(text.slice(last, m.index));
        out += `<code>${esc(m[1])}</code>`;
        last = re.lastIndex;
      }
      if (last < text.length) out += esc(text.slice(last));
      return out;
    }

    function renderInlineMdHtml(text) {
      let out = '';
      const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) out += esc(text.slice(last, m.index));
        if (m[1] !== undefined) {
          out += `<code>${esc(m[1])}</code>`;
        } else if (m[2] !== undefined) {
          out += `<strong>${renderCodeSpansHtml(m[2])}</strong>`;
        } else if (m[3] !== undefined && m[4] !== undefined) {
          const href = safeHref(m[4]);
          out += href
            ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(m[3])}</a>`
            : esc(m[3]);
        }
        last = re.lastIndex;
      }
      if (last < text.length) out += esc(text.slice(last));
      return out;
    }

    function renderMarkdownHtml(md) {
      const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      let listTag = '';
      let listItems = [];
      const flushList = () => {
        if (!listItems.length) return;
        blocks.push(`<${listTag} class="upd-md-list">${listItems.join('')}</${listTag}>`);
        listItems = [];
        listTag = '';
      };
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          flushList();
          continue;
        }
        const hm = line.match(/^#{1,6}\s+(.+)$/);
        if (hm) {
          flushList();
          blocks.push(`<div class="upd-md-h">${renderInlineMdHtml(hm[1])}</div>`);
          continue;
        }
        const um = line.match(/^[-*]\s+(.+)$/);
        if (um) {
          if (listTag && listTag !== 'ul') flushList();
          listTag = 'ul';
          listItems.push(`<li>${renderInlineMdHtml(um[1])}</li>`);
          continue;
        }
        const om = line.match(/^\d+\.\s+(.+)$/);
        if (om) {
          if (listTag && listTag !== 'ol') flushList();
          listTag = 'ol';
          listItems.push(`<li>${renderInlineMdHtml(om[1])}</li>`);
          continue;
        }
        flushList();
        blocks.push(`<p class="upd-md-p">${renderInlineMdHtml(line)}</p>`);
      }
      flushList();
      return blocks.join('');
    }

    function renderUpdaterModal() {
      const hasUpd = !!(updState.check && updState.check.has_update && !updState.reloading);
      const latestVer = hasUpd ? esc(updState.check.latest) : '';
      const relHref = safeHref(updState.releaseUrl);
      const body = `
        <div class="upd-card">
          <div class="upd-head">
            <div class="upd-meta">
              <span class="upd-ver">v${esc(curVer)}</span>
              <span class="upd-mgr">${esc(pkgMgr)}</span>
              <span class="upd-badge is-${esc(updState.tone)}">${esc(updState.badge)}</span>
              <a class="upd-link" href="${esc(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
            </div>
            <div class="upd-actions">
              <button type="button" class="control upd-btn" id="updCheckBtn"${updState.busy || updState.reloading ? ' disabled' : ''}>${t('检查更新', 'Check for Updates')}</button>
              ${
                hasUpd
                  ? `<button type="button" class="control upd-btn primary" id="updRunBtn"${updState.busy ? ' disabled' : ''}>${t('立即更新至 v', 'Update to v')}${latestVer}</button>`
                  : ''
              }
            </div>
          </div>
          <div class="upd-msg">${esc(updState.msg)}</div>
          ${
            updState.notes || relHref
              ? `<div class="upd-notes">
                  ${updState.notes ? `<div class="upd-notes-md">${renderMarkdownHtml(updState.notes)}</div>` : ''}
                  ${relHref ? `<a class="upd-link" href="${esc(relHref)}" target="_blank" rel="noopener noreferrer">${t('在 GitHub 查看完整更新日志 ↗', 'View full release notes on GitHub ↗')}</a>` : ''}
                </div>`
              : ''
          }
          ${updState.log ? `<pre class="upd-pre">${esc(updState.log)}</pre>` : ''}
        </div>
        <p class="upd-hint">${t('直接从 GitHub Releases 检查最新版本并校验 SHA256 后升级；/etc/solstice-traffic 历史统计数据会自动保留。', 'Checks GitHub Releases and verifies SHA256 before installing. Historical traffic data in /etc/solstice-traffic is preserved automatically.')}</p>
      `;
      openDrawer(t('Solstice 流量统计 · 版本与更新', 'Solstice Traffic · Version & Updates'), body, 'updater');
      const chkBtn = $('#updCheckBtn');
      const runBtn = $('#updRunBtn');
      if (chkBtn) chkBtn.onclick = runTrafficCheck;
      if (runBtn) runBtn.onclick = runTrafficUpgrade;
    }

    function runTrafficCheck() {
      if (updState.busy || updState.reloading) return;
      if (typeof fs === 'undefined' || !fs || typeof fs.exec !== 'function') {
        updState.tone = 'err';
        updState.badge = t('不可用', 'Unavailable');
        updState.msg = t('当前环境不支持 LuCI fs.exec 调用。', 'LuCI fs.exec is unavailable in this environment.');
        renderUpdaterModal();
        return;
      }
      updState.busy = true;
      updState.log = '';
      updState.notes = '';
      updState.releaseUrl = '';
      updState.check = null;
      updState.tone = 'busy';
      updState.badge = t('检查中…', 'Checking…');
      updState.msg = t('正在从 GitHub 获取最新版本信息…', 'Fetching latest release metadata from GitHub…');
      renderUpdaterModal();

      fs.exec(UPDATER_BIN, ['check'])
        .then((res) => {
          const data = parseExecJson(res);
          if (!data || !data.ok) {
            updState.tone = 'err';
            updState.badge = t('检查失败', 'Check Failed');
            updState.msg =
              (data && data.error) ||
              (res && res.stderr && res.stderr.trim()) ||
              t('无法连接 GitHub Releases。', 'Failed to reach GitHub Releases.');
            updState.log = (data && data.log) || '';
            return;
          }
          updState.check = data;
          if (data.has_update) {
            updState.tone = 'update';
            updState.badge = t('有新版本 v' + data.latest, 'Update v' + data.latest);
            updState.msg = t(
              '当前 v' + data.current + ' → 最新 v' + data.latest + (data.asset_name ? '（' + data.asset_name + '）' : ''),
              'Current v' + data.current + ' → Latest v' + data.latest + (data.asset_name ? ' (' + data.asset_name + ')' : ''),
            );
            updState.notes = data.notes || '';
            updState.releaseUrl = data.release_url || '';
            $('#verBtn')?.classList.add('has-update');
          } else {
            updState.tone = 'ok';
            updState.badge = t('已是最新', 'Up to Date');
            updState.msg = t(
              '当前版本 v' + data.current + ' 已是 GitHub 最新版本。',
              'Current version v' + data.current + ' is already the latest release.',
            );
          }
        })
        .catch((err) => {
          updState.tone = 'err';
          updState.badge = t('检查失败', 'Check Failed');
          updState.msg = String(err && err.message ? err.message : err);
        })
        .finally(() => {
          updState.busy = false;
          if ($('#drawer')?.open && drawerKind === 'updater') renderUpdaterModal();
        });
    }

    function runTrafficUpgrade() {
      if (updState.busy || updState.reloading) return;
      if (typeof fs === 'undefined' || !fs || typeof fs.exec !== 'function') return;
      updState.busy = true;
      updState.log = '';
      updState.tone = 'busy';
      updState.badge = t('更新中…', 'Updating…');
      updState.msg = t(
        '正在从 GitHub 下载、校验 SHA256 并安装新版本，请勿关闭页面…',
        'Downloading from GitHub, verifying SHA256, and installing. Please keep this page open…',
      );
      renderUpdaterModal();

      fs.exec(UPDATER_BIN, ['upgrade'])
        .then((res) => {
          const data = parseExecJson(res);
          if (!data || !data.ok) {
            updState.tone = 'err';
            updState.badge = t('更新失败', 'Update Failed');
            updState.msg =
              (data && data.error) ||
              (res && res.stderr && res.stderr.trim()) ||
              t('更新失败，请查看日志。', 'Upgrade failed. See log below.');
            updState.log = (data && data.log) || '';
            return;
          }
          updState.reloading = true;
          updState.tone = 'ok';
          updState.badge = t('更新成功', 'Updated');
          updState.msg = t(
            '已从 v' + data.from + ' 更新至 v' + data.to + '，正在自动刷新页面…',
            'Updated from v' + data.from + ' to v' + data.to + '. Reloading page…',
          );
          setTimeout(() => {
            if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
              window.location.reload();
            }
          }, 1500);
        })
        .catch((err) => {
          updState.tone = 'err';
          updState.badge = t('更新失败', 'Update Failed');
          updState.msg = String(err && err.message ? err.message : err);
        })
        .finally(() => {
          if (!updState.reloading) updState.busy = false;
          if ($('#drawer')?.open && drawerKind === 'updater') renderUpdaterModal();
        });
    }

    $('#verBtn')?.addEventListener('click', () => {
      renderUpdaterModal();
    });

    let cssReadyTimer = 0;
    let lastChartW = 0;
    let lastChartH = 0;
    let resizeRaf = 0;
    let ro = null;
    let cleaned = false;
    let everConnected = false;
    let inFlight = false;
    let detachCheckTimer = 0;

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      mo.disconnect();
      ro?.disconnect();
      document.removeEventListener('solstice-appearance', syncDark);
      window.removeEventListener('pagehide', cleanup);
      if (cssReadyTimer) clearTimeout(cssReadyTimer);
      if (detachCheckTimer) clearTimeout(detachCheckTimer);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      if (closeTimer) clearTimeout(closeTimer);
      try { poll.remove(pollFn); } catch {}
    }
    window.addEventListener('pagehide', cleanup, { once: true });

    const scheduleDetachCheck = () => {
      if (!everConnected || cleaned || detachCheckTimer) return;
      detachCheckTimer = setTimeout(() => {
        detachCheckTimer = 0;
        if (!cleaned && everConnected && !host.isConnected) cleanup();
      }, 250);
    };

    const markCssReady = () => {
      if (cleaned || host.dataset.cssReady === '1') return;
      clearTimeout(cssReadyTimer);
      cssReadyTimer = 0;
      if (host.isConnected) everConnected = true;
      host.dataset.cssReady = '1';
      host.style.visibility = '';
      document.dispatchEvent(new CustomEvent('solstice-shadow-ready'));
      const wrap = $('#chartWrap');
      lastChartW = Math.round(wrap?.clientWidth || 0);
      lastChartH = Math.round(wrap?.clientHeight || 0);
      renderAll();
    };
    const cssLink = root.querySelector('link[rel="stylesheet"]');
    if (cssLink) {
      cssLink.addEventListener('load', markCssReady, { once: true });
      cssLink.addEventListener('error', markCssReady, { once: true });
    }
    cssReadyTimer = setTimeout(markCssReady, 350);

    requestAnimationFrame(() => {
      if (cleaned) return;
      if (host.isConnected) everConnected = true;
      const wrap = $('#chartWrap');
      const w0 = Math.round(wrap?.clientWidth || 0);
      const h0 = Math.round(wrap?.clientHeight || 0);
      const changed = w0 !== lastChartW || h0 !== lastChartH;
      lastChartW = w0;
      lastChartH = h0;
      if (host.dataset.cssReady === '1' && changed && w0 > 0) renderAll();
      if (window.ResizeObserver && wrap) {
        ro = new ResizeObserver(() => {
          if (cleaned) return;
          if (host.isConnected) {
            everConnected = true;
          } else {
            scheduleDetachCheck();
            return;
          }
          const w = Math.round(wrap.clientWidth || 0);
          const h = Math.round(wrap.clientHeight || 0);
          if (!w || (Math.abs(w - lastChartW) < 4 && Math.abs(h - lastChartH) < 4)) return;
          lastChartW = w;
          lastChartH = h;
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (!cleaned) renderAll();
          });
        });
        ro.observe(wrap);
      }
    });

    const pollFn = async () => {
      if (cleaned) return;
      if (host.isConnected) {
        everConnected = true;
      } else if (everConnected) {
        scheduleDetachCheck();
        return;
      } else {
        return;
      }
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const res = await callSummary();
        if (cleaned || !host.isConnected) return;
        if (res && res.ok) {
          state.db = res;
          renderAll();
        }
      } catch {}
      finally {
        inFlight = false;
      }
    };
    poll.add(pollFn, 30);

    return host;
  },
});
