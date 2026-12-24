// Standalone verification for luci-app-solstice-traffic LuCI View (Day, Night, Mobile 390px).
// Runs independently of any specific LuCI theme (works on Bootstrap, Solstice, etc.).
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright-core");

const trafficRoot = path.resolve(__dirname, "../htdocs");
const distDir = path.resolve(__dirname, "../dist");

const html = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body { margin: 0; padding: 16px; background: #f0f3f8; font-family: system-ui, sans-serif; }
  html[data-darkmode="true"] body { background: #101927; color: #eef4ff; }
  #view { max-width: 1200px; margin: 0 auto; }
</style>
<script>
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const sync = () => document.documentElement.setAttribute("data-darkmode", String(mq.matches));
  mq.addEventListener("change", sync); sync();
</script>
</head>
<body><div id="view"></div>
<script>
  window.addEventListener("load", async () => {
    const src = await fetch("/luci-static/resources/view/status/solstice_traffic.js").then(r => r.text());
    const E = (tag, attrs = {}) => {
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
      return el;
    };
    const rpc = { declare: () => async () => window.__TRAFFIC_DATA };
    const poll = { add: () => {} };
    const view = { extend: (o) => o };
    const fn = new Function("view", "rpc", "poll", "E", src.replace(/'require [^']+';/g, ""));
    const mod = fn(view, rpc, poll, E);
    const data = await mod.load();
    const node = mod.render(data);
    document.getElementById("view").appendChild(node);
  });
</script>
</body></html>`;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1120 }, colorScheme: "light" });
    const errors = [];
    page.on("pageerror", (e) => { errors.push(e.message); console.error(e); });

    await page.route("**/*", async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p.startsWith("/luci-static/solstice-traffic/") || p.startsWith("/luci-static/resources/view/status/solstice_traffic.js")) {
        return route.fulfill({ path: path.join(trafficRoot, p) });
      }
      if (p === "/admin/status/solstice_traffic") {
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
      }
      return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
    });

    await page.addInitScript(() => {
      const days = Array.from({ length: 30 }, (_, i) => {
        const d = i + 1;
        const k = d <= 8 ? "2026-11-" + (22 + d) : "2026-12-" + String(d - 8).padStart(2, "0");
        const w = 0.7 + 0.5 * Math.abs(Math.sin(i * 1.3));
        const gb = 1073741824;
        return {
          k,
          kd: Math.round(28 * w * gb), ku: Math.round(3.1 * w * gb),
          md: Math.round(3.2 * w * gb), mu: Math.round(0.4 * w * gb),
          pd: Math.round(9.4 * w * gb), pu: Math.round(1.4 * w * gb),
          od: Math.round(1.2 * w * gb), ou: Math.round(0.4 * w * gb),
        };
      });
        const hours = days.slice(-24).map((x, i) => ({
          ...x,
          k: "2026-12-23 " + String(i).padStart(2, "0") + ":00",
          kd: Math.round(x.kd / 24), ku: Math.round(x.ku / 24),
          md: Math.round(x.md / 24), mu: Math.round(x.mu / 24),
          pd: Math.round(x.pd / 24), pu: Math.round(x.pu / 24),
          od: Math.round(x.od / 24), ou: Math.round(x.ou / 24),
        }));
        const mkDev = (ip, mac, name, kind, iface, rxF, txF) => ({
          ip, mac, name, kind, iface, online: true,
          days: Object.fromEntries(days.map((d) => [d.k, [Math.round(d.kd * rxF), Math.round(d.ku * txF)]])),
          hours: Object.fromEntries(hours.map((h) => [h.k, [Math.round(h.kd * rxF), Math.round(h.ku * txF)]])),
        });
      window.__TRAFFIC_DATA = {
        ok: true,
        updated_at: Math.floor(Date.now() / 1000),
        live: { down_bps: 8500000, up_bps: 1200000, direct_pct: 75, proxy_pct: 22, other_pct: 3 },
        hours,
        days,
        months: days.slice(-12).map((x, i) => ({
          ...x, k: "2026-" + String(i + 1).padStart(2, "0"),
          kd: x.kd * 28, ku: x.ku * 28, md: x.md * 28, mu: x.mu * 28,
          pd: x.pd * 28, pu: x.pu * 28, od: x.od * 28, ou: x.ou * 28,
        })),
        hourly_avg: [1.1,0.9,0.5,0.3,0.25,0.3,0.6,1.2,1.9,2.3,2.6,2.4,2.8,2.5,2.2,2.4,2.7,3.1,3.8,4.9,5.8,6.2,5.4,3.3].map((g) => Math.round(g * 1073741824)),
        devices: [
          mkDev("192.168.1.104", "02:00:00:00:01:04", "Studio MacBook Pro", "wifi", "5 GHz", 0.35, 0.35),
          mkDev("192.168.1.10", "02:00:00:00:00:10", "Synology DS923+", "wired", "LAN", 0.28, 0.40),
          mkDev("192.168.1.48", "02:00:00:00:00:48", "客厅 Apple TV 4K", "wired", "LAN", 0.22, 0.08),
          mkDev("192.168.1.55", "02:00:00:00:00:55", "PlayStation 5", "wired", "LAN", 0.14, 0.05),
          mkDev("192.168.1.118", "02:00:00:00:01:18", "iPhone 16 Pro", "wifi", "5 GHz", 0.11, 0.06),
          mkDev("192.168.1.200", "02:00:00:00:02:00", "智能洗衣机", "wifi", "2.4 GHz", 0.03, 0.02),
        ],
      };
    });

    await page.goto("http://solstice.test/admin/status/solstice_traffic");
    await page.locator("#sol-traffic-host").waitFor();
    // Simulate Solstice shell transient reparenting right after mount
    await page.evaluate(() => {
      const h = document.querySelector("#sol-traffic-host");
      const p = h && h.parentElement;
      if (h && p) {
        p.removeChild(h);
        p.appendChild(h);
      }
    });
    await page.waitForTimeout(500);
    const { silCount, vis, cssReady } = await page.evaluate(() => {
      const h = document.querySelector("#sol-traffic-host");
      return {
        silCount: h.shadowRoot.querySelectorAll(".dev-row .sil-ico").length,
        vis: getComputedStyle(h).visibility,
        cssReady: h.dataset.cssReady,
      };
    });
    assert.equal(vis, "visible", "Traffic host must remain visible after transient reparenting");
    assert.equal(cssReady, "1", "Traffic host must complete cssReady after transient reparenting");
    assert.equal(silCount, 6, "All 6 device rows must render Solstice hardware silhouette icons");
    await page.screenshot({ path: path.join(distDir, "prod-traffic-day.png"), fullPage: true });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(distDir, "prod-traffic-night.png"), fullPage: true });
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const trOv = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: path.join(distDir, "prod-traffic-mobile.png"), fullPage: true });
    assert.equal(trOv, 0, "Traffic mobile overflow: " + trOv);
    assert.deepEqual(errors, [], "Zero JS errors expected");
    console.log("PASS: Traffic Statistics LuCI View (Day/Night/Mobile 0px overflow)");
  } finally {
    await browser.close();
  }
})();
