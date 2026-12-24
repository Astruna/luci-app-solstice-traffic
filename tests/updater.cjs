#!/usr/bin/env node
/**
 * Solstice Traffic Updater & Installer End-to-End Verification Suite
 * Tests tools/package.py, root/usr/libexec/solstice-traffic/update.sh, and install.sh
 * against a local mock GitHub HTTP server and sandboxed root filesystem.
 */
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

function runSh(script, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", [script, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const ROOT = path.resolve(__dirname, "..");
const UPDATE_SH = path.join(ROOT, "root/usr/libexec/solstice-traffic/update.sh");
const INSTALL_SH = path.join(ROOT, "install.sh");

function createUcodeShim(dir) {
  const shim = path.join(dir, "ucode-shim.js");
  fs.writeFileSync(
    shim,
    `#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "-") {
  console.error("Expected '-' as first arg");
  process.exit(2);
}
const ARGV = args.slice(1);
let code = fs.readFileSync(0, "utf8");
code = code
  .replace(/^\\s*import\\s+\\{\\s*readfile\\s*\\}\\s+from\\s+['"]fs['"];?/gm, "")
  .replace(/\\bfor\\s*\\(\\s*let\\s+(\\w+)\\s+in\\s+([^)]+)\\)/g, "for (let $1 of $2)");

const readfile = (p) => fs.readFileSync(p, "utf8");
const json = (s) => JSON.parse(s);
const trim = (s) => String(s || "").trim();
const lc = (s) => String(s || "").toLowerCase();
const replace = (s, re, rep) => String(s || "").replace(re, rep);
const match = (s, re) => String(s || "").match(re);
const index = (s, sub) => String(s || "").indexOf(sub);
const substr = (s, start, len) => {
  const str = String(s || "");
  const st = start < 0 ? Math.max(0, str.length + start) : start;
  return len === undefined ? str.slice(st) : str.slice(st, st + len);
};
const length = (s) => (s ? s.length : 0);
const split = (s, sep) => String(s || "").split(sep);
const int = (x) => parseInt(x, 10) || 0;
const type = (x) => (x === null ? "null" : Array.isArray(x) ? "array" : typeof x);
const sprintf = (fmt, val) => (fmt === "%J\\n" ? JSON.stringify(val) + "\\n" : String(val));
const print = (s) => process.stdout.write(String(s));
const warn = (s) => process.stderr.write(String(s));
const exit = (c) => process.exit(c || 0);

new Function(
  "ARGV","readfile","json","trim","lc","replace","match","index","substr","length","split","int","type","sprintf","print","warn","exit",
  code
)(ARGV, readfile, json, trim, lc, replace, match, index, substr, length, split, int, type, sprintf, print, warn, exit);
`,
    { mode: 0o755 }
  );
  return shim;
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

(async () => {
  // 0. Static OpenWrt 23.05 ucode compatibility & POSIX shell syntax checks
  for (const script of [INSTALL_SH, UPDATE_SH]) {
    execFileSync("sh", ["-n", script]);
    const src = fs.readFileSync(script, "utf8");
    const ucodeBlocks = [...src.matchAll(/<<'UCODE_EOF'([\s\S]*?)UCODE_EOF/g)].map((m) => m[1]).join("\n");
    assert(ucodeBlocks.length > 0, `${path.basename(script)} should contain ucode blocks`);
    assert(!/\?\.|\?\.\[/.test(ucodeBlocks), `${path.basename(script)} ucode must not use optional chaining`);
    assert(!/let\s*\[/.test(ucodeBlocks), `${path.basename(script)} ucode must not use array destructuring`);
    assert(!/\(\?:|\\x[0-9a-fA-F]{2}|\[[^\]]*\\[sSdDwW]/.test(ucodeBlocks), `${path.basename(script)} ucode regexes must be POSIX ERE compatible`);
  }

  // 1. Test tools/package.py --ipk --release-meta & tarball permissions
  execFileSync("python3", [path.join(ROOT, "tools/package.py"), "--ipk", "--release-meta", "--notes", "Initial release"], {
    cwd: ROOT,
  });
  const tarPath = path.join(ROOT, "dist/luci-app-solstice-traffic-1.0.tar.gz");
  const ipkPath = path.join(ROOT, "dist/luci-app-solstice-traffic_1.0-1_all.ipk");
  const latestMetaPath = path.join(ROOT, "dist/latest.json");
  const sumsPath = path.join(ROOT, "dist/SHA256SUMS");
  assert(fs.existsSync(tarPath), "Tarball must be created");
  assert(fs.existsSync(ipkPath), "IPK must be created");
  assert(fs.existsSync(latestMetaPath), "latest.json must be created");
  assert(fs.existsSync(sumsPath), "SHA256SUMS must be created");

  const tarList = execFileSync("tar", ["-tvzf", tarPath], { encoding: "utf8" });
  assert.match(tarList, /^-rwxr-xr-x.*usr\/libexec\/solstice-traffic\/update\.sh$/m, "update.sh must have 0755 mode");
  assert.match(tarList, /^-rwxr-xr-x.*etc\/init\.d\/solstice-traffic$/m, "init.d script must have 0755 mode");
  assert.match(tarList, /usr\/share\/solstice-traffic\/version$/m, "version file must be packaged in tarball");

  const tarBytes = fs.readFileSync(tarPath);
  const tarHash = sha256(tarBytes);

  // 2. Spin up mock GitHub HTTP server
  let mode = "latest";
  let corruptHash = false;
  let omitHash = false;
  let badAssetName = false;
  let serveIpk = false;
  const fakeIpkBytes = Buffer.from("FAKE_TRAFFIC_IPK_DATA");
  const fakeIpkHash = sha256(fakeIpkBytes);
  const server = http.createServer((req, res) => {
    if (req.url === "/Astruna/luci-app-solstice-traffic/releases/latest/download/latest.json") {
      if (mode === "api-fallback") {
        res.writeHead(404);
        return res.end("Not Found");
      }
      const assets = {};
      if (serveIpk) {
        assets.ipk = { name: "luci-app-solstice-traffic_1.0-1_all.ipk", sha256: fakeIpkHash };
      }
      assets.tar = {
        name: badAssetName ? "../evil-traffic.tar.gz" : "luci-app-solstice-traffic-1.0.tar.gz",
        ...(omitHash ? {} : { sha256: corruptHash ? "0".repeat(64) : tarHash }),
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        version: "1.0",
        tag: "v1.0",
        notes: "- Added GitHub one-click updater\n- Added one-line installer",
        published_at: "2026-12-24T12:00:00Z",
        assets,
      }));
    }

    if (req.url === "/repos/Astruna/luci-app-solstice-traffic/releases/latest") {
      const base = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        tag_name: "v1.0",
        body: "API fallback release notes",
        published_at: "2026-12-24T12:00:00Z",
        html_url: `${base}/Astruna/luci-app-solstice-traffic/releases/tag/v1.0`,
        assets: [
          {
            name: "luci-app-solstice-traffic-1.0.tar.gz",
            browser_download_url: `${base}/Astruna/luci-app-solstice-traffic/releases/download/v1.0/luci-app-solstice-traffic-1.0.tar.gz`,
          },
          {
            name: "SHA256SUMS",
            browser_download_url: `${base}/Astruna/luci-app-solstice-traffic/releases/download/v1.0/SHA256SUMS`,
          },
        ],
      }));
    }

    if (req.url === "/Astruna/luci-app-solstice-traffic/releases/download/v1.0/SHA256SUMS") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      return res.end(`${corruptHash ? "f".repeat(64) : tarHash}  luci-app-solstice-traffic-1.0.tar.gz\n`);
    }

    if (req.url === "/Astruna/luci-app-solstice-traffic/releases/download/v1.0/luci-app-solstice-traffic-1.0.tar.gz") {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      return res.end(tarBytes);
    }

    if (req.url === "/Astruna/luci-app-solstice-traffic/releases/download/v1.0/luci-app-solstice-traffic_1.0-1_all.ipk") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(fakeIpkBytes);
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "solstice-traffic-upd-test-"));
  const fakeRoot = path.join(workDir, "root");
  const lockDir = path.join(workDir, "update.lock");
  const ucodeShim = createUcodeShim(workDir);

  try {
    fs.mkdirSync(path.join(fakeRoot, "usr/share/solstice-traffic"), { recursive: true });
    fs.mkdirSync(path.join(fakeRoot, "etc/solstice-traffic"), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, "usr/share/solstice-traffic/version"), "1.0-rc1\n");
    const histData = '{"hours":[{"k":"2026-12-24 12:00","kd":12345}]}\n';
    fs.writeFileSync(path.join(fakeRoot, "etc/solstice-traffic/data.json"), histData);

    const env = {
      ...process.env,
      SOLSTICE_TRAFFIC_GITHUB_BASE: baseUrl,
      SOLSTICE_TRAFFIC_API_BASE: baseUrl,
      SOLSTICE_TRAFFIC_ROOT: fakeRoot,
      SOLSTICE_TRAFFIC_UCODE: ucodeShim,
      SOLSTICE_TRAFFIC_PKG_MGR: "tar",
      SOLSTICE_TRAFFIC_LOCK_DIR: lockDir,
    };

    const runUpd = async (arg, customEnv = env) => {
      const r = await runSh(UPDATE_SH, [arg], customEnv);
      return { status: r.status, json: JSON.parse(r.stdout.trim()), stderr: r.stderr };
    };

    // 3. Invalid action rejected
    const bad = await runUpd("rm -rf /");
    assert.notEqual(bad.status, 0);
    assert.equal(bad.json.ok, false);

    // 4. version
    const ver = await runUpd("version");
    assert.equal(ver.status, 0);
    assert.equal(ver.json.ok, true);
    assert.equal(ver.json.current, "1.0-rc1");
    assert.equal(ver.json.pkg_mgr, "tar");

    // 5. check via latest.json
    const chk = await runUpd("check");
    assert.equal(chk.status, 0);
    assert.equal(chk.json.ok, true);
    assert.equal(chk.json.has_update, true);
    assert.equal(chk.json.latest, "1.0");

    // 6. check via GitHub Releases API fallback
    mode = "api-fallback";
    const chkApi = await runUpd("check");
    assert.equal(chkApi.status, 0);
    assert.equal(chkApi.json.ok, true);
    assert.equal(chkApi.json.latest, "1.0");
    mode = "latest";

    // 7. fail-closed on missing SHA256
    omitHash = true;
    const noHash = await runUpd("upgrade");
    assert.notEqual(noHash.status, 0);
    assert.equal(noHash.json.ok, false);
    assert.match(noHash.json.error, /SHA256/i);
    omitHash = false;

    // 8. fail-closed on corrupted SHA256
    corruptHash = true;
    const badHash = await runUpd("upgrade");
    assert.notEqual(badHash.status, 0);
    assert.equal(badHash.json.ok, false);
    assert.match(badHash.json.error, /mismatch/i);
    corruptHash = false;

    // 9. reject unsafe path-traversal asset name
    badAssetName = true;
    const evilName = await runUpd("upgrade");
    assert.notEqual(evilName.status, 0);
    assert.equal(evilName.json.ok, false);
    badAssetName = false;

    // 10. successful tar upgrade preserves /etc/solstice-traffic/data.json and bumps version
    const upg = await runUpd("upgrade");
    assert.equal(upg.status, 0);
    assert.equal(upg.json.ok, true);
    assert.equal(upg.json.from, "1.0-rc1");
    assert.equal(upg.json.to, "1.0");
    assert.equal(fs.readFileSync(path.join(fakeRoot, "usr/share/solstice-traffic/version"), "utf8").trim(), "1.0");
    assert.equal(fs.readFileSync(path.join(fakeRoot, "etc/solstice-traffic/data.json"), "utf8"), histData);

    // 11. opkg .ipk dispatch path
    serveIpk = true;
    const fakeBin = path.join(workDir, "bin");
    fs.mkdirSync(fakeBin, { recursive: true });
    const opkgLog = path.join(workDir, "opkg.log");
    fs.writeFileSync(
      path.join(fakeBin, "opkg"),
      `#!/bin/sh\nprintf '%s\\n' "$*" > "${opkgLog}"\nexit 0\n`,
      { mode: 0o755 }
    );
    const opkgEnv = {
      ...env,
      SOLSTICE_TRAFFIC_PKG_MGR: "opkg",
      PATH: `${fakeBin}:${process.env.PATH}`,
    };
    const upgIpk = await runUpd("upgrade", opkgEnv);
    assert.equal(upgIpk.status, 0);
    assert.equal(upgIpk.json.ok, true);
    assert.equal(upgIpk.json.pkg_mgr, "ipk");
    assert.match(fs.readFileSync(opkgLog, "utf8"), /install --force-reinstall .*luci-app-solstice-traffic_1\.0-1_all\.ipk/);
    serveIpk = false;

    // 12. install.sh fresh install + uninstall (preserves history) + purge
    const instRoot = path.join(workDir, "install-root");
    fs.mkdirSync(path.join(instRoot, "etc/solstice-traffic"), { recursive: true });
    fs.writeFileSync(path.join(instRoot, "etc/solstice-traffic/data.json"), histData);
    const instEnv = { ...env, SOLSTICE_TRAFFIC_ROOT: instRoot };

    const instRes = await runSh(INSTALL_SH, [], instEnv);
    assert.equal(instRes.status, 0, instRes.stderr);
    assert(fs.existsSync(path.join(instRoot, "usr/libexec/solstice-traffic/update.sh")));
    assert.equal(fs.readFileSync(path.join(instRoot, "usr/share/solstice-traffic/version"), "utf8").trim(), "1.0");

    const uninstRes = await runSh(INSTALL_SH, ["--uninstall"], instEnv);
    assert.equal(uninstRes.status, 0, uninstRes.stderr);
    assert(!fs.existsSync(path.join(instRoot, "usr/libexec/solstice-traffic/update.sh")));
    assert(fs.existsSync(path.join(instRoot, "etc/solstice-traffic/data.json")), "Uninstall must preserve history by default");

    const purgeRes = await runSh(INSTALL_SH, ["--purge"], instEnv);
    assert.equal(purgeRes.status, 0, purgeRes.stderr);
    assert(!fs.existsSync(path.join(instRoot, "etc/solstice-traffic/data.json")), "--purge must remove history");

    console.log("ALL TRAFFIC UPDATER & INSTALLER TESTS PASSED");
  } finally {
    server.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
