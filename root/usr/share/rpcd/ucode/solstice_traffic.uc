'use strict';

import { readfile } from 'fs';

const RAM_PATH  = '/tmp/solstice-traffic.json';
const DISK_PATH = '/etc/solstice-traffic/data.json';

function loadDb() {
  for (let p in [RAM_PATH, DISK_PATH]) {
    let raw = readfile(p);
    if (!raw) continue;
    try {
      let parsed = json(raw);
      if (type(parsed) == 'object') return parsed;
    } catch (e) {}
  }
  return null;
}

function num(v) {
  return (type(v) == 'int' || type(v) == 'double') ? v : 0;
}

const methods = {
  summary: {
    call: function() {
      // Pure non-blocking file read: never spawn subprocesses inside single-threaded rpcd.
      // procd daemon.sh runs /usr/libexec/solstice-traffic/collect.uc every 60s.
      let db = loadDb();
      if (!db) return { ok: false, error: 'no_data' };

      let hCnt = type(db.hourly_cnt) == 'array' ? db.hourly_cnt : [];
      let hSum = type(db.hourly_sum) == 'array' ? db.hourly_sum : [];
      let hourlyAvg = [];
      for (let i = 0; i < 24; i++) {
        let cnt = num(hCnt[i]);
        hourlyAvg[i] = cnt > 0 ? int(num(hSum[i]) / cnt) : 0;
      }

      let devs = [];
      if (type(db.devices) == 'object') {
        for (let ip, d in db.devices) {
          if (type(d) != 'object') continue;
          devs[length(devs)] = {
            ip: type(d.ip) == 'string' ? d.ip : ip,
            mac: type(d.mac) == 'string' ? d.mac : '',
            name: type(d.name) == 'string' ? d.name : ip,
            kind: type(d.kind) == 'string' ? d.kind : 'wired',
            iface: type(d.iface) == 'string' ? d.iface : 'LAN',
            online: !!d.online,
            last_seen: num(d.last_seen),
            days: type(d.days) == 'object' ? d.days : {},
            hours: type(d.hours) == 'object' ? d.hours : {},
          };
        }
      }

      return {
        ok: true,
        updated_at: num(db.updated_at),
        flow_offloading: !!db.flow_offloading,
        live: type(db.live) == 'object' ? db.live : {},
        hours: type(db.hours) == 'array' ? db.hours : [],
        days: type(db.days) == 'array' ? db.days : [],
        months: type(db.months) == 'array' ? db.months : [],
        hourly_avg: hourlyAvg,
        devices: devs,
      };
    }
  }
};

return { 'luci.solstice-traffic': methods };
