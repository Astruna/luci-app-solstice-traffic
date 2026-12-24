#!/usr/bin/ucode
/* Solstice Traffic Collector: reads nftables solstice_traffic counters every 60s,
 * aggregates 24h hourly / 31d daily / 12m monthly + dual-stack per-LAN-device totals in RAM,
 * and flushes atomically to persistent storage every 15 minutes (or on --flush).
 * Compatible with OpenWrt 23.05.0+ ucode (no optional chaining, no finally, no getpid).
 */
'use strict';

import { readfile, open, popen, mkdir, rename, stat, lsdir, rmdir, unlink } from 'fs';
import { cursor } from 'uci';

const RAM_PATH  = '/tmp/solstice-traffic.json';
const LOCK_DIR  = '/tmp/solstice-traffic.lock';
const DISK_DIR  = '/etc/solstice-traffic';
const DISK_PATH = DISK_DIR + '/data.json';
const MAX_DEVICES = 256;
const MIN_EPOCH = 1700000000;
const FORCE_FLUSH = index(ARGV, '--flush') >= 0;
const WAIT_LOCK   = FORCE_FLUSH || index(ARGV, '--wait') >= 0;

function absInt(v) { return v < 0 ? -v : v; }

let activeTmp = null;

function acquireLock(waitSec) {
  let deadline = time() + (waitSec || 0);
  while (true) {
    if (mkdir(LOCK_DIR, 0o700)) return true;
    let st = stat(LOCK_DIR);
    let nowTs = time();
    if (st && nowTs >= MIN_EPOCH && (st.mtime || 0) >= MIN_EPOCH && (nowTs - st.mtime) > 120) {
      let stale = LOCK_DIR + '.stale.' + nowTs;
      if (rename(LOCK_DIR, stale)) {
        rmdir(stale);
        if (mkdir(LOCK_DIR, 0o700)) return true;
      }
    }
    if (time() >= deadline) return false;
    sleep(200);
  }
}

if (!acquireLock(WAIT_LOCK ? 5 : 0)) exit(0);

// Ensure LOCK_DIR and any in-flight temp file are cleaned up on procd SIGTERM/SIGINT
if (type(signal) == 'function') {
  try {
    let onSig = function() {
      if (activeTmp) unlink(activeTmp);
      rmdir(LOCK_DIR);
      exit(0);
    };
    signal('TERM', onSig);
    signal('INT', onSig);
  } catch (e) {}
}

function readJson(path) {
  let raw = readfile(path);
  if (!raw) return null;
  try { return json(raw); } catch (e) { return null; }
}

function writeAtomic(path, obj) {
  let tmp = path + '.tmp';
  let payload = sprintf('%J\n', obj);
  let f = open(tmp, 'w', 0o600);
  if (!f) return false;
  activeTmp = tmp;
  let written = f.write(payload);
  let flushed = (written == length(payload)) ? f.flush() : null;
  let closed = f.close();
  if (written != length(payload) || flushed == null || closed == null) {
    unlink(tmp);
    activeTmp = null;
    return false;
  }
  if (!rename(tmp, path)) {
    unlink(tmp);
    activeTmp = null;
    return false;
  }
  activeTmp = null;
  return true;
}

function emptyBucket(key) {
  return { k: key, kd: 0, ku: 0, md: 0, mu: 0, pd: 0, pu: 0, od: 0, ou: 0 };
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function timeKeys(ts) {
  let t = localtime(ts);
  let y = t.year, m = pad2(t.mon), d = pad2(t.mday), h = pad2(t.hour);
  return {
    hour: `${y}-${m}-${d} ${h}:00`,
    day: `${y}-${m}-${d}`,
    month: `${y}-${m}`,
    hourIdx: t.hour,
  };
}

function detectLanIfs() {
  let set = {};
  let list = [];
  let add = function(d) {
    if (type(d) == 'string' && length(d) && match(d, /^[A-Za-z0-9_.:@-]+$/) && !set[d]) {
      set[d] = true;
      push(list, d);
    }
  };
  let ifaces = ['lan'];
  try {
    let u = cursor();
    u.foreach('firewall', 'zone', function(s) {
      if (s && s.name == 'lan') {
        let nets = type(s.network) == 'array' ? s.network : (type(s.network) == 'string' ? split(s.network, /\s+/) : []);
        for (let n in nets) if (length(n) && index(ifaces, n) < 0) push(ifaces, n);
      }
    });
  } catch (e) {}
  for (let ifn in ifaces) {
    if (!match(ifn, /^[A-Za-z0-9_.-]+$/)) continue;
    let p = popen(`ubus -t 3 call 'network.interface.${ifn}' status 2>/dev/null`, 'r');
    if (p) {
      let raw = p.read('all');
      p.close();
      try {
        let j = json(raw);
        if (j && type(j.l3_device) == 'string' && length(j.l3_device)) add(j.l3_device);
        else if (j && type(j.device) == 'string' && length(j.device)) add(j.device);
      } catch (e) {}
    }
  }
  if (!length(list)) {
    try {
      let u = cursor();
      add(u.get('network', 'lan', 'device'));
    } catch (e) {}
  }
  if (!length(list)) add('br-lan');
  return { set, list };
}

function readNft() {
  let p = popen('nft -j list table inet solstice_traffic 2>/dev/null', 'r');
  if (!p) return null;
  let out = p.read('all');
  p.close();
  if (!out) return null;
  let parsed;
  try { parsed = json(out); } catch (e) { return null; }
  if (!parsed || type(parsed.nftables) != 'array') return null;

  let counters = {
    kernel_direct_rx: 0, kernel_direct_tx: 0,
    mihomo_direct_rx: 0, mihomo_direct_tx: 0,
    mihomo_proxy_rx: 0,  mihomo_proxy_tx: 0,
    other_rx: 0,         other_tx: 0,
  };
  let devRx = {}, devTx = {}, devRx6 = {}, devTx6 = {};

  for (let item in parsed.nftables) {
    if (item && item.counter && exists(counters, item.counter.name)) {
      counters[item.counter.name] = item.counter.bytes || 0;
    } else if (item && item.set && (
      item.set.name == 'lan_rx_dev' || item.set.name == 'lan_tx_dev' ||
      item.set.name == 'lan_rx_dev6' || item.set.name == 'lan_tx_dev6'
    )) {
      let target = item.set.name == 'lan_rx_dev' ? devRx
        : item.set.name == 'lan_tx_dev' ? devTx
        : item.set.name == 'lan_rx_dev6' ? devRx6 : devTx6;
      for (let el in (item.set.elem || [])) {
        let e = el ? el.elem : null;
        if (e && type(e.val) == 'string' && e.counter) {
          let k = (item.set.name == 'lan_rx_dev6' || item.set.name == 'lan_tx_dev6') ? lc(e.val) : e.val;
          target[k] = e.counter.bytes || 0;
        }
      }
    }
  }
  return { counters, devRx, devTx, devRx6, devTx6 };
}

function readHostMeta(lanInfo) {
  let lanSet = (lanInfo && lanInfo.set) ? lanInfo.set : { 'br-lan': true };
  let lanList = (lanInfo && lanInfo.list) ? lanInfo.list : ['br-lan'];
  let byIp = {};
  // 1. DHCP leases: <ts> <mac> <ip> <hostname> <cid>
  let leases = readfile('/tmp/dhcp.leases') || '';
  for (let line in split(leases, '\n')) {
    let parts = split(trim(line), /\s+/);
    if (length(parts) >= 4) {
      let mac = uc(parts[1]), ip = parts[2], host = parts[3];
      byIp[ip] = {
        mac,
        name: (host && host != '*') ? host : null,
        online: false,
      };
    }
  }
  // 2. ARP table filtered strictly to LAN devices so WAN gateways never pollute LAN hosts
  let arp = readfile('/proc/net/arp') || '';
  let lines = split(arp, '\n');
  for (let i = 1; i < length(lines); i++) {
    let parts = split(trim(lines[i]), /\s+/);
    if (length(parts) >= 6) {
      let ip = parts[0], flags = hex(parts[2]), mac = uc(parts[3]), dev = parts[5];
      if (!lanSet[dev]) continue;
      if (mac == '00:00:00:00:00:00') continue;
      if (!byIp[ip]) byIp[ip] = { mac, name: null, online: false };
      if (!byIp[ip].mac) byIp[ip].mac = mac;
      if (flags & 2) byIp[ip].online = true;
    }
  }
  // 3. Wireless station MACs (only query ubus when Wi-Fi PHYs exist, with 3s timeout)
  let wifiMacs = {};
  let phys = lsdir('/sys/class/ieee80211') || [];
  let wp = length(phys) ? popen('ubus -t 3 call luci-rpc getWirelessDevices 2>/dev/null', 'r') : null;
  if (wp) {
    let raw = wp.read('all');
    wp.close();
    try {
      let wj = json(raw);
      if (type(wj) == 'object') {
        for (let rName, radio in wj) {
          let rBand = (radio && radio.config) ? radio.config.band : '';
          let band = rBand == '5g' ? '5 GHz' : (rBand == '6g' ? '6 GHz' : '2.4 GHz');
          let ifaces = (radio && type(radio.interfaces) == 'array') ? radio.interfaces : [];
          for (let iface in ifaces) {
            if (!iface || !iface.ifname || !match('' + iface.ifname, /^[A-Za-z0-9_.:-]+$/)) continue;
            let ap = popen(`ubus -t 3 call iwinfo assoclist '{"device":"${iface.ifname}"}' 2>/dev/null`, 'r');
            if (!ap) continue;
            let araw = ap.read('all');
            ap.close();
            try {
              let aj = json(araw);
              let res = (aj && type(aj.results) == 'array') ? aj.results : [];
              for (let st in res) {
                if (st && st.mac) wifiMacs[uc(st.mac)] = band;
              }
            } catch (e) {}
          }
        }
      }
    } catch (e) {}
  }
  for (let ip, info in byIp) {
    if (info.mac && wifiMacs[info.mac]) {
      info.kind = 'wifi';
      info.iface = wifiMacs[info.mac];
      info.online = true;
    } else {
      info.kind = 'wired';
      info.iface = 'LAN';
    }
  }
  // 4. Map LAN IPv6 neighbor addresses -> MAC -> primary IPv4 key for dual-stack merging
  let macToV4 = {};
  for (let ip, info in byIp) {
    if (info.mac && !macToV4[info.mac]) macToV4[info.mac] = ip;
  }
  let v6ToMac = {};
  for (let lif in lanList) {
    let np = popen(`ip -6 neigh show dev '${lif}' 2>/dev/null`, 'r');
    if (np) {
      let nout = np.read('all') || '';
      np.close();
      for (let line in split(nout, '\n')) {
        let m = match(trim(line), /^([0-9a-fA-F:]+)\s+.*lladdr\s+([0-9a-fA-F:]{17})/);
        if (m && !match(lc(m[1]), /^fe80:/)) {
          v6ToMac[lc(m[1])] = uc(m[2]);
        }
      }
    }
  }
  return { byIp, macToV4, v6ToMac, wifiMacs };
}

function detectFlowOffloading() {
  try {
    let u = cursor();
    let v = u.get('firewall', '@defaults[0]', 'flow_offloading');
    return v == '1' || v === true;
  } catch (e) {}
  return false;
}

function readMihomoSplit(db) {
  // Pair (port, secret) strictly within the same enabled package; default OpenClash port to 9090
  let port = null, secret = '';
  try {
    let u = cursor();
    let specs = [
      ['openclash', 'config', 'enable', '0', 'config', 'cn_port', '9090', 'dashboard_password'],
      ['mihomo', 'config', 'enabled', '1', 'mixin', 'api_port', '9090', 'api_secret'],
      ['nikki', 'config', 'enabled', '1', 'mixin', 'api_port', '9090', 'api_secret'],
    ];
    for (let sp in specs) {
      let pkg = sp[0], sec = sp[1], enOpt = sp[2], enExpect = sp[3], apiSec = sp[4];
      let enVal = u.get(pkg, sec, enOpt);
      // OpenClash uses enable != '0' (defaults on when config exists); mihomo/nikki use enabled == '1'
      if (pkg == 'openclash') {
        if (enVal == '0' || u.get(pkg, sec) == null) continue;
      } else {
        if (enVal != enExpect) continue;
      }
      let p = u.get(pkg, apiSec, sp[5]) || u.get(pkg, sec, sp[5]) || sp[6];
      if (p && match('' + p, /^[0-9]{2,5}$/)) {
        port = '' + p;
        secret = u.get(pkg, apiSec, sp[7]) || u.get(pkg, sec, sp[7]) || '';
        break;
      }
    }
  } catch (e) {}
  if (!port) return null;
  let cleanSec = replace('' + secret, /[\r\n]/g, '');
  let hdrFile = null;
  let cmd = '';
  if (length(cleanSec)) {
    hdrFile = '/tmp/solstice-traffic-hdr.tmp';
    let hf = open(hdrFile, 'w', 0o600);
    if (hf) {
      let escCurl = replace(replace(cleanSec, /\\/g, '\\\\'), /"/g, '\\"');
      hf.write(`header = "Authorization: Bearer ${escCurl}"\n`);
      hf.close();
    } else {
      hdrFile = null;
    }
  }
  let safeSec = replace(cleanSec, /'/g, "'\\''");
  let fetchHdr = length(safeSec) ? `--header='Authorization: Bearer ${safeSec}'` : '';
  let curlCfg = hdrFile ? `-K '${hdrFile}'` : '';
  cmd = `if command -v curl >/dev/null 2>&1; then curl -sS --max-time 2 --max-filesize 2097152 ${curlCfg} 'http://127.0.0.1:${port}/connections' 2>/dev/null; elif command -v uclient-fetch >/dev/null 2>&1; then uclient-fetch -q -T 2 -O - ${fetchHdr} 'http://127.0.0.1:${port}/connections' 2>/dev/null; fi`;
  let p = popen(cmd, 'r');
  if (!p) {
    if (hdrFile) unlink(hdrFile);
    return null;
  }
  let raw = p.read(2097152);
  p.close();
  if (hdrFile) unlink(hdrFile);
  if (!raw || substr(raw, 0, 1) != '{' || length(raw) >= 2097152) return null;
  let parsed;
  try { parsed = json(raw); } catch (e) { return null; }
  let conns = parsed ? parsed.connections : null;
  if (type(conns) != 'array') return null;

  let prevConns = (db && type(db.prev_conns) == 'object') ? db.prev_conns : {};
  let nextConns = {};
  let pRxD = 0, pTxD = 0, dRxD = 0, dTxD = 0;
  let pRxS = 0, pTxS = 0, dRxS = 0, dTxS = 0;
  let kept = 0;

  for (let c in conns) {
    if (!c) continue;
    let id = type(c.id) == 'string' ? c.id : '';
    let rx = c.download || 0, tx = c.upload || 0;
    let pr = (id && prevConns[id]) ? prevConns[id] : null;
    let tracked = false;
    if (id && kept < 512) {
      nextConns[id] = [rx, tx];
      kept++;
      tracked = true;
    }
    let drx = (pr && rx >= pr[0]) ? (rx - pr[0]) : (tracked ? rx : 0);
    let dtx = (pr && tx >= pr[1]) ? (tx - pr[1]) : (tracked ? tx : 0);
    // In Mihomo/Clash /connections, chains[0] is the final exit outbound node
    let chains = type(c.chains) == 'array' ? c.chains : [];
    let exitNode = length(chains) ? uc('' + chains[0]) : '';
    if (exitNode == 'REJECT' || exitNode == 'REJECT-DROP') continue;
    let isDirect = (exitNode == 'DIRECT' || exitNode == 'COMPATIBLE' || exitNode == 'PASS');
    if (isDirect) {
      dRxD += drx; dTxD += dtx;
      dRxS += rx;  dTxS += tx;
    } else {
      pRxD += drx; pTxD += dtx;
      pRxS += rx;  pTxS += tx;
    }
  }
  if (db) db.prev_conns = nextConns;

  // Prefer per-tick connection deltas so idle long-lived connections never bias current traffic;
  // fall back to active-connection totals only when all current deltas are zero.
  let totDelta = pRxD + dRxD + pTxD + dTxD;
  let pRx = totDelta > 0 ? pRxD : pRxS;
  let dRx = totDelta > 0 ? dRxD : dRxS;
  let pTx = totDelta > 0 ? pTxD : pTxS;
  let dTx = totDelta > 0 ? dTxD : dTxS;
  let totRx = pRx + dRx, totTx = pTx + dTx, totAll = totRx + totTx;
  if (totAll <= 0) return null;
  let fallback = (pRx + pTx) * 1.0 / totAll;
  return {
    rxRatio: totRx > 0 ? (pRx * 1.0 / totRx) : fallback,
    txRatio: totTx > 0 ? (pTx * 1.0 / totTx) : fallback,
  };
}

function deltaOf(cur, prev) {
  if (prev == null || cur < prev) return cur; // counter reset after reboot/reload
  return cur - prev;
}

function upsert(arr, key, maxLen) {
  for (let item in arr) if (item && item.k == key) return item;
  let b = emptyBucket(key);
  push(arr, b);
  sort(arr, (a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  while (length(arr) > maxLen) shift(arr);
  return b;
}

function addDelta(bucket, d) {
  bucket.kd += d.kd; bucket.ku += d.ku;
  bucket.md += d.md; bucket.mu += d.mu;
  bucket.pd += d.pd; bucket.pu += d.pu;
  bucket.od += d.od; bucket.ou += d.ou;
}

function mergeDeviceStats(dst, src) {
  for (let dk, pair in (src.days || {})) {
    if (!dst.days[dk]) dst.days[dk] = [0, 0];
    dst.days[dk][0] += pair[0] || 0;
    dst.days[dk][1] += pair[1] || 0;
  }
  for (let hk, pair in (src.hours || {})) {
    if (!dst.hours[hk]) dst.hours[hk] = [0, 0];
    dst.hours[hk][0] += pair[0] || 0;
    dst.hours[hk][1] += pair[1] || 0;
  }
  if ((src.last_seen || 0) > (dst.last_seen || 0)) dst.last_seen = src.last_seen;
}

// Wrap main collection in try/catch (ucode has no `finally`) so LOCK_DIR is always released
try {
let db = readJson(RAM_PATH) || readJson(DISK_PATH) || {
  version: 1,
  updated_at: 0,
  last_flush: 0,
  prev_nft: null,
  prev_dev: {},
  prev_dev6: {},
  live: { down_bps: 0, up_bps: 0, proxy_pct: 0, direct_pct: 0, other_pct: 0 },
  hours: [],
  days: [],
  months: [],
  hourly_sum: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
  hourly_cnt: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
  last_hour_key: '',
  devices: {},
};
if (type(db.prev_dev) != 'object') db.prev_dev = {};
if (type(db.prev_dev6) != 'object') db.prev_dev6 = {};
if (type(db.devices) != 'object') db.devices = {};

let snap = readNft();
let now = time();
let ntpReady = now >= MIN_EPOCH;
let jumpedBack = ntpReady && db.updated_at > 0 && now < db.updated_at - 300;
let clockValid = ntpReady && !jumpedBack;
db.flow_offloading = detectFlowOffloading();

if (snap) {
  let tk = timeKeys(now);
  let c = snap.counters;
  let p = db.prev_nft;
  let d = {
    kd: p ? deltaOf(c.kernel_direct_rx, p.kernel_direct_rx) : 0,
    ku: p ? deltaOf(c.kernel_direct_tx, p.kernel_direct_tx) : 0,
    md: p ? deltaOf(c.mihomo_direct_rx, p.mihomo_direct_rx) : 0,
    mu: p ? deltaOf(c.mihomo_direct_tx, p.mihomo_direct_tx) : 0,
    pd: p ? deltaOf(c.mihomo_proxy_rx,  p.mihomo_proxy_rx)  : 0,
    pu: p ? deltaOf(c.mihomo_proxy_tx,  p.mihomo_proxy_tx)  : 0,
    od: p ? deltaOf(c.other_rx,         p.other_rx)         : 0,
    ou: p ? deltaOf(c.other_tx,         p.other_tx)         : 0,
  };
  // Universal Mihomo/OpenClash/Nikki fallback: only engage when kernel proxy marking is truly unused
  // (cumulative table counters == 0), so direct-only ticks never get misattributed when kernel mark is active.
  if (p && c.mihomo_proxy_rx == 0 && c.mihomo_proxy_tx == 0 && (d.md > 0 || d.mu > 0)) {
    let ratio = readMihomoSplit(db);
    if (ratio) {
      let prx = int(d.md * ratio.rxRatio + 0.5);
      let ptx = int(d.mu * ratio.txRatio + 0.5);
      if (prx > d.md) prx = d.md;
      if (ptx > d.mu) ptx = d.mu;
      d.pd = prx; d.md -= prx;
      d.pu = ptx; d.mu -= ptx;
    }
  }
  let rawDt = (db.updated_at > 0 && now > db.updated_at) ? (now - db.updated_at) : 60;
  let dt = rawDt < 1 ? 1 : (rawDt > 300 ? 300 : rawDt);
  if (p && clockValid) {
    let hb  = upsert(db.hours, tk.hour, 24);
    let dbk = upsert(db.days, tk.day, 31);
    let mb  = upsert(db.months, tk.month, 12);
    addDelta(hb, d);
    addDelta(dbk, d);
    addDelta(mb, d);

    let dDown = d.kd + d.md + d.pd + d.od;
    let dUp   = d.ku + d.mu + d.pu + d.ou;
    let dTot  = dDown + dUp;
    db.live = {
      down_bps: int(dDown / dt),
      up_bps: int(dUp / dt),
      direct_pct: dTot > 0 ? ((d.kd + d.ku + d.md + d.mu) * 100.0 / dTot) : 0,
      proxy_pct:  dTot > 0 ? ((d.pd + d.pu) * 100.0 / dTot) : 0,
      other_pct:  dTot > 0 ? ((d.od + d.ou) * 100.0 / dTot) : 0,
    };

    if (db.last_hour_key != tk.hour) {
      db.hourly_cnt[tk.hourIdx] = (db.hourly_cnt[tk.hourIdx] || 0) + 1;
      db.last_hour_key = tk.hour;
    }
    db.hourly_sum[tk.hourIdx] = (db.hourly_sum[tk.hourIdx] || 0) + dTot;
  } else {
    db.live = { down_bps: 0, up_bps: 0, proxy_pct: 0, direct_pct: 0, other_pct: 0 };
    if (clockValid) {
      upsert(db.hours, tk.hour, 24);
      upsert(db.days, tk.day, 31);
      upsert(db.months, tk.month, 12);
    }
  }
  db.prev_nft = c;

  // Per-LAN-device deltas (IPv4 + IPv6 merged into dual-stack hosts by MAC)
  let lanInfo = detectLanIfs();
  let hMeta = readHostMeta(lanInfo);
  let hosts = hMeta.byIp;
  let macToV4 = hMeta.macToV4;
  let v6ToMac = hMeta.v6ToMac;
  let wifiMacs = hMeta.wifiMacs;

  // Reconcile DHCP IPv4 changes for the same MAC so history is never split across duplicate IP keys
  for (let dip in keys(db.devices)) {
    let drec = db.devices[dip];
    if (!drec || !drec.mac || match(dip, /:/)) continue;
    let curV4 = macToV4[drec.mac];
    if (curV4 && curV4 != dip) {
      if (db.devices[curV4]) {
        mergeDeviceStats(db.devices[curV4], drec);
      } else {
        drec.ip = curV4;
        db.devices[curV4] = drec;
      }
      delete db.devices[dip];
    }
  }

  // Map existing IPv4 historical devices by MAC & fold any orphan IPv6 records once MAC is known
  for (let dip, drec in db.devices) {
    if (drec && drec.mac && !match(dip, /:/) && !macToV4[drec.mac]) macToV4[drec.mac] = dip;
  }
  for (let dip in keys(db.devices)) {
    if (!match(dip, /:/)) continue;
    let drec = db.devices[dip];
    let m = (drec && drec.mac) || v6ToMac[lc(dip)];
    let v4 = m ? macToV4[m] : null;
    if (v4 && db.devices[v4]) {
      mergeDeviceStats(db.devices[v4], drec);
      delete db.devices[dip];
    }
  }

  let v6Extra = {};
  let seenV6 = {};
  for (let ip6 in keys(snap.devRx6 || {})) seenV6[ip6] = true;
  for (let ip6 in keys(snap.devTx6 || {})) seenV6[ip6] = true;
  for (let ip6 in keys(seenV6)) {
    let curR6 = snap.devRx6[ip6] || 0;
    let curT6 = snap.devTx6[ip6] || 0;
    let prev6 = db.prev_dev6[ip6];
    let dr6 = (p && clockValid) ? (prev6 ? deltaOf(curR6, prev6.r) : curR6) : 0;
    let dt6 = (p && clockValid) ? (prev6 ? deltaOf(curT6, prev6.t) : curT6) : 0;
    if (curR6 > 0 || curT6 > 0) db.prev_dev6[ip6] = { r: curR6, t: curT6 };
    if (dr6 == 0 && dt6 == 0) continue;
    let mac = v6ToMac[ip6] || '';
    let targetKey = (mac && macToV4[mac]) ? macToV4[mac] : ip6;
    if (!v6Extra[targetKey]) v6Extra[targetKey] = { r: 0, t: 0, mac };
    v6Extra[targetKey].r += dr6;
    v6Extra[targetKey].t += dt6;
    if (mac && !v6Extra[targetKey].mac) v6Extra[targetKey].mac = mac;
  }

  let seenIps = {};
  for (let ip in keys(snap.devRx)) seenIps[ip] = true;
  for (let ip in keys(snap.devTx)) seenIps[ip] = true;
  for (let ip in keys(hosts)) seenIps[ip] = true;
  for (let ip in keys(v6Extra)) seenIps[ip] = true;

  for (let ip in keys(seenIps)) {
    let curR = snap.devRx[ip] || 0;
    let curT = snap.devTx[ip] || 0;
    let prev = db.prev_dev[ip];
    let extra = v6Extra[ip];
    let dr = ((p && clockValid) ? (prev ? deltaOf(curR, prev.r) : curR) : 0) + (extra ? extra.r : 0);
    let dtb = ((p && clockValid) ? (prev ? deltaOf(curT, prev.t) : curT) : 0) + (extra ? extra.t : 0);
    if (curR > 0 || curT > 0) db.prev_dev[ip] = { r: curR, t: curT };
    else if (exists(db.prev_dev, ip)) delete db.prev_dev[ip];

    let hm = hosts[ip] || {};
    let mac = hm.mac || (extra ? extra.mac : '') || '';
    let kind = hm.kind || (mac && wifiMacs[mac] ? 'wifi' : 'wired');
    let iface = hm.iface || (mac && wifiMacs[mac] ? wifiMacs[mac] : 'LAN');
    if (!db.devices[ip]) {
      if (dr == 0 && dtb == 0 && !hm.online) continue;
      db.devices[ip] = {
        ip, mac, name: hm.name || ip,
        kind, iface,
        online: !!hm.online || (dr > 0 || dtb > 0), last_seen: now,
        days: {}, hours: {},
      };
    }
    let rec = db.devices[ip];
    if (mac) rec.mac = mac;
    if (hm.name) rec.name = hm.name;
    if (hm.kind || (mac && wifiMacs[mac])) rec.kind = kind;
    if (hm.iface || (mac && wifiMacs[mac])) rec.iface = iface;
    rec.online = !!hm.online || (dr > 0 || dtb > 0);
    if (dr > 0 || dtb > 0 || hm.online) rec.last_seen = now;

    if (clockValid && (dr > 0 || dtb > 0)) {
      if (!rec.days[tk.day]) rec.days[tk.day] = [0, 0];
      rec.days[tk.day][0] += dr;
      rec.days[tk.day][1] += dtb;
      if (!rec.hours[tk.hour]) rec.hours[tk.hour] = [0, 0];
      rec.hours[tk.hour][0] += dr;
      rec.hours[tk.hour][1] += dtb;
    }

    let dKeys = sort(keys(rec.days));
    while (length(dKeys) > 31) delete rec.days[shift(dKeys)];
    let hKeys = sort(keys(rec.hours));
    while (length(hKeys) > 24) delete rec.hours[shift(hKeys)];
  }

  // Mark disappeared devices offline & prune stale devices (24h TTL for unresolved ephemeral IPv6, 35d for normal)
  if (clockValid) {
    let cutoffDay = timeKeys(now - 31 * 86400).day;
    let cutoffHour = timeKeys(now - 24 * 3600).hour;
    for (let ip in keys(db.devices)) {
      let rec = db.devices[ip];
      if (!seenIps[ip]) rec.online = false;
      let isEphemeralV6 = match(ip, /:/) && !rec.mac;
      let ttl = isEphemeralV6 ? 86400 : 3024000;
      if (!rec.online && (now - (rec.last_seen || 0)) > ttl) {
        delete db.devices[ip];
        continue;
      }
      for (let dk in keys(rec.days || {})) {
        if (dk < cutoffDay) delete rec.days[dk];
      }
      for (let hk in keys(rec.hours || {})) {
        if (hk < cutoffHour) delete rec.hours[hk];
      }
    }
    // Enforce hard cap (MAX_DEVICES) so flash & ubus 1MB payload never overflow
    let allDevs = keys(db.devices);
    if (length(allDevs) > MAX_DEVICES) {
      sort(allDevs, (a, b) => {
        let ra = db.devices[a], rb = db.devices[b];
        if (!!ra.online != !!rb.online) return ra.online ? 1 : -1;
        return (ra.last_seen || 0) - (rb.last_seen || 0);
      });
      let dropN = length(allDevs) - MAX_DEVICES;
      for (let i = 0; i < dropN; i++) delete db.devices[allDevs[i]];
    }
  }
  // Reset prev_dev whenever a host leaves the live nft set so post-reload counters never undercount
  for (let ip in keys(db.prev_dev)) {
    if (!exists(snap.devRx, ip) && !exists(snap.devTx, ip)) {
      delete db.prev_dev[ip];
    }
  }
  for (let ip6 in keys(db.prev_dev6)) {
    if (!seenV6[ip6]) delete db.prev_dev6[ip6];
  }

  // Reset updated_at even on backward clock step (once NTP is valid) so clockValid never latches forever
  if (ntpReady) db.updated_at = now;
  let diskExists = !!stat(DISK_PATH);
  let needFlush = FORCE_FLUSH || !diskExists || (clockValid && (!db.last_flush || absInt(now - db.last_flush) >= 900));
  if (needFlush) {
    mkdir(DISK_DIR, 0o700);
    let prevFlush = db.last_flush;
    if (clockValid) db.last_flush = now;
    let savedPrevConns = db.prev_conns;
    delete db.prev_conns;
    let flushedOk = writeAtomic(DISK_PATH, db);
    db.prev_conns = savedPrevConns;
    if (!flushedOk) {
      db.last_flush = prevFlush;
    }
  }
  writeAtomic(RAM_PATH, db);
}
} catch (e) {
  warn('solstice-traffic: ' + e + '\n');
}
rmdir(LOCK_DIR);
