#!/bin/sh
# Solstice Traffic — In-page GitHub updater backend (invoked via LuCI rpcd ACL)
# Actions: version | check | upgrade
set -eu

# When executed as root (production rpcd), lock down PATH and ignore caller-supplied env overrides
# to prevent env-injection RCE / SSRF / arbitrary directory deletion via rpcd file.exec.
REPO="Astruna/luci-app-solstice-traffic"
if [ "$(id -u)" -eq 0 ]; then
	PATH="/usr/sbin:/usr/bin:/sbin:/bin"
	export PATH
	GITHUB_BASE="https://github.com"
	API_BASE="https://api.github.com"
	ROOT=""
	UCODE_BIN="ucode"
	LOCK_DIR="/tmp/solstice-traffic-update.lock"
	PKG_MGR_OVERRIDE=""
	TMP_BASE="/tmp"
else
	GITHUB_BASE="${SOLSTICE_TRAFFIC_GITHUB_BASE:-https://github.com}"
	API_BASE="${SOLSTICE_TRAFFIC_API_BASE:-https://api.github.com}"
	ROOT="${SOLSTICE_TRAFFIC_ROOT:-}"
	UCODE_BIN="${SOLSTICE_TRAFFIC_UCODE:-ucode}"
	LOCK_DIR="${SOLSTICE_TRAFFIC_LOCK_DIR:-/tmp/solstice-traffic-update.lock}"
	PKG_MGR_OVERRIDE="${SOLSTICE_TRAFFIC_PKG_MGR:-}"
	TMP_BASE="${TMPDIR:-/tmp}"
fi

ACTION="${1:-}"
TMPDIR_WORK=""
LOCK_HELD="0"

cleanup() {
	if [ -n "$TMPDIR_WORK" ] && [ -d "$TMPDIR_WORK" ]; then
		rm -rf "$TMPDIR_WORK"
	fi
	TMPDIR_WORK=""
	if [ "$LOCK_HELD" = "1" ]; then
		LOCK_HELD="0"
		rm -rf "$LOCK_DIR"
	fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

json_err() {
	msg="$1"
	log_text="${2:-}"
	"$UCODE_BIN" - "$msg" "$log_text" <<'UCODE_EOF'
let msg = ARGV[0], logText = ARGV[1];
let out = { ok: false, error: msg };
if (logText) out.log = logText;
print(sprintf("%J\n", out));
UCODE_EOF
}

detect_pkg_mgr() {
	if [ -n "$PKG_MGR_OVERRIDE" ]; then
		printf '%s' "$PKG_MGR_OVERRIDE"
		return
	fi
	if command -v apk >/dev/null 2>&1; then
		printf 'apk'
	elif command -v opkg >/dev/null 2>&1; then
		printf 'opkg'
	else
		printf 'tar'
	fi
}

get_current_version() {
	if [ -f "${ROOT}/usr/share/solstice-traffic/version" ]; then
		tr -d ' \t\r\n' < "${ROOT}/usr/share/solstice-traffic/version"
		return
	fi
	if [ -z "$ROOT" ] && command -v opkg >/dev/null 2>&1; then
		v="$(opkg list-installed luci-app-solstice-traffic 2>/dev/null | awk '{print $3}' | sed 's/-[^-]*$//')"
		if [ -n "$v" ]; then
			printf '%s' "$v"
			return
		fi
	fi
	if [ -z "$ROOT" ] && command -v apk >/dev/null 2>&1; then
		v="$(apk info -ev luci-app-solstice-traffic 2>/dev/null | sed -n 's/^luci-app-solstice-traffic-//p' | sed 's/-r[0-9]*$//' | head -n 1)"
		if [ -n "$v" ]; then
			printf '%s' "$v"
			return
		fi
	fi
	printf '0.0.0'
}

fetch_to() {
	url="$1"
	out="$2"
	timeout="${3:-15}"
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --connect-timeout 6 --max-time "$timeout" -H "User-Agent: luci-app-solstice-traffic-updater" "$url" -o "$out"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -T "$timeout" -U "luci-app-solstice-traffic-updater" -O "$out" "$url"
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -q -T "$timeout" -U "luci-app-solstice-traffic-updater" -O "$out" "$url"
	else
		return 127
	fi
}

sha256_file() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | awk '{print $1}'
	else
		return 127
	fi
}

acquire_lock() {
	if mkdir "$LOCK_DIR" 2>/dev/null; then
		LOCK_HELD="1"
		printf '%s\n' "$$" > "${LOCK_DIR}/pid.tmp" && mv "${LOCK_DIR}/pid.tmp" "${LOCK_DIR}/pid"
		return 0
	fi
	stale="0"
	if [ -f "${LOCK_DIR}/pid" ]; then
		old_pid="$(cat "${LOCK_DIR}/pid" 2>/dev/null || true)"
		case "$old_pid" in
			''|*[!0-9]*) stale="1" ;;
			*)
				if ! kill -0 "$old_pid" 2>/dev/null; then
					stale="1"
				fi
				;;
		esac
	else
		if find "$LOCK_DIR" -maxdepth 0 -mmin +2 2>/dev/null | grep -q .; then
			stale="1"
		fi
	fi
	if [ "$stale" = "1" ]; then
		if mv "$LOCK_DIR" "${LOCK_DIR}.stale.$$" 2>/dev/null; then
			rm -rf "${LOCK_DIR}.stale.$$"
			if mkdir "$LOCK_DIR" 2>/dev/null; then
				LOCK_HELD="1"
				printf '%s\n' "$$" > "${LOCK_DIR}/pid.tmp" && mv "${LOCK_DIR}/pid.tmp" "${LOCK_DIR}/pid"
				return 0
			fi
		fi
	fi
	return 1
}

# Only allow the 3 fixed subcommands (no arbitrary URLs or parameters)
case "$ACTION" in
	version|check|upgrade) ;;
	*)
		json_err "Invalid action"
		exit 1
		;;
esac

CUR_VER="$(get_current_version)"
PKG_MGR="$(detect_pkg_mgr)"

if [ "$ACTION" = "version" ]; then
	"$UCODE_BIN" - "$CUR_VER" "$PKG_MGR" "$REPO" "${GITHUB_BASE}/${REPO}" <<'UCODE_EOF'
let cur = ARGV[0], mgr = ARGV[1], repo = ARGV[2], repoUrl = ARGV[3];
print(sprintf("%J\n", {
	ok: true,
	current: cur,
	pkg_mgr: mgr,
	repo: repo,
	repo_url: repoUrl
}));
UCODE_EOF
	exit 0
fi

TMPDIR_WORK="$(mktemp -d "${TMP_BASE}/solstice-traffic-upd.XXXXXX")"

# Acquire atomic lock for upgrade
if [ "$ACTION" = "upgrade" ]; then
	if ! acquire_lock; then
		json_err "Another update is already in progress"
		exit 1
	fi
fi

# Fetch GitHub release metadata (prefer latest.json; fallback to GitHub Releases API)
META_FILE="${TMPDIR_WORK}/meta.json"
META_KIND=""
LATEST_URL="${GITHUB_BASE}/${REPO}/releases/latest/download/latest.json"
API_URL="${API_BASE}/repos/${REPO}/releases/latest"

if fetch_to "$LATEST_URL" "$META_FILE" 10 2>/dev/null && [ -s "$META_FILE" ]; then
	META_KIND="latest"
elif fetch_to "$API_URL" "$META_FILE" 10 2>/dev/null && [ -s "$META_FILE" ]; then
	META_KIND="api"
else
	json_err "Unable to reach GitHub releases (no release published yet or network/HTTPS error)"
	exit 1
fi

CHECK_JSON="${TMPDIR_WORK}/check.json"
if ! "$UCODE_BIN" - "$META_FILE" "$META_KIND" "$CUR_VER" "$PKG_MGR" "$GITHUB_BASE" "$REPO" > "$CHECK_JSON" <<'UCODE_EOF'
import { readfile } from 'fs';

let metaPath = ARGV[0], kind = ARGV[1], curVer = ARGV[2], mgr = ARGV[3], ghBase = ARGV[4], repo = ARGV[5];
let raw = readfile(metaPath);
let data = null;
try { data = json(raw); } catch (e) {}
if (!data || type(data) != 'object') {
	exit(2);
}

function isSafeVer(v) {
	return type(v) == 'string' && !!match(v, /^[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9._-]+)?$/);
}

function isSafeTag(t) {
	return type(t) == 'string' && !!match(t, /^v?[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[A-Za-z0-9._-]+)?$/);
}

function isSafeName(n) {
	return type(n) == 'string' && !!match(n, /^luci-app-solstice-traffic[A-Za-z0-9._-]*\.(ipk|apk|tar\.gz)$/) && index(n, '..') < 0;
}

function isSafeUrl(u) {
	if (type(u) != 'string' || !u || match(u, /[\s\x00-\x1f]/)) return false;
	return index(u, ghBase + '/' + repo + '/') == 0
		|| index(u, 'https://objects.githubusercontent.com/') == 0
		|| index(u, 'https://release-assets.githubusercontent.com/') == 0;
}

function parseSemver(v) {
	let s = replace(trim(v || '0.0.0'), /^v/i, '');
	let dash = index(s, '-');
	let pre = dash >= 0 ? substr(s, dash + 1) : '';
	let core = dash >= 0 ? substr(s, 0, dash) : s;
	let parts = split(core, '.');
	return {
		maj: int(parts[0] || 0),
		min: int(parts[1] || 0),
		pat: int(parts[2] || 0),
		pre: pre
	};
}

function cmpPre(a, b) {
	if (a == b) return 0;
	if (!a) return 1;
	if (!b) return -1;
	let ma = match(a, /^([A-Za-z._-]+)([0-9]+)$/);
	let mb = match(b, /^([A-Za-z._-]+)([0-9]+)$/);
	if (ma && mb && lc(ma[1]) == lc(mb[1])) {
		let na = int(ma[2]), nb = int(mb[2]);
		if (na != nb) return na > nb ? 1 : -1;
		return 0;
	}
	return a > b ? 1 : -1;
}

function cmpSemver(a, b) {
	let pa = parseSemver(a), pb = parseSemver(b);
	if (pa.maj != pb.maj) return pa.maj > pb.maj ? 1 : -1;
	if (pa.min != pb.min) return pa.min > pb.min ? 1 : -1;
	if (pa.pat != pb.pat) return pa.pat > pb.pat ? 1 : -1;
	return cmpPre(pa.pre, pb.pre);
}

let prefOrder = mgr == 'apk' ? ['apk', 'tar']
	: mgr == 'opkg' ? ['ipk', 'tar']
	: ['tar'];

let latest = '';
let tag = '';
let notes = '';
let publishedAt = '';
let releaseUrl = `${ghBase}/${repo}/releases`;
let assetKind = '';
let assetName = '';
let assetUrl = '';
let sha256 = '';
let sumsUrl = '';

if (kind == 'latest') {
	let rawVer = replace(trim(data.version || ''), /^v/i, '');
	let rawTag = trim(data.tag || (rawVer ? 'v' + rawVer : ''));
	latest = isSafeVer(rawVer) ? rawVer : '';
	tag = isSafeTag(rawTag) ? rawTag : (latest ? 'v' + latest : '');
	notes = trim(data.notes || '');
	publishedAt = trim(data.published_at || '');
	if (tag) releaseUrl = `${ghBase}/${repo}/releases/tag/${tag}`;
	let assets = data.assets || {};
	for (let k in prefOrder) {
		if (assets[k] && isSafeName(assets[k].name)) {
			let candUrl = assets[k].url || (tag ? `${ghBase}/${repo}/releases/download/${tag}/${assets[k].name}` : '');
			if (!isSafeUrl(candUrl)) continue;
			assetKind = k;
			assetName = assets[k].name;
			assetUrl = candUrl;
			sha256 = lc(trim(assets[k].sha256 || ''));
			break;
		}
	}
} else {
	if (data.message && !data.tag_name) {
		print(sprintf("%J\n", { ok: false, current: curVer, error: data.message }));
		exit(0);
	}
	let rawTag = trim(data.tag_name || '');
	let rawVer = replace(rawTag, /^v/i, '');
	tag = isSafeTag(rawTag) ? rawTag : '';
	latest = isSafeVer(rawVer) ? rawVer : '';
	notes = trim(data.body || '');
	publishedAt = trim(data.published_at || '');
	releaseUrl = (data.html_url && isSafeUrl(data.html_url)) ? data.html_url : (tag ? `${ghBase}/${repo}/releases/tag/${tag}` : releaseUrl);
	let list = data.assets || [];
	for (let a in list) {
		if (a && a.name == 'SHA256SUMS' && isSafeUrl(a.browser_download_url)) {
			sumsUrl = a.browser_download_url;
		}
	}
	for (let k in prefOrder) {
		let suffix = k == 'tar' ? '.tar.gz' : '.' + k;
		for (let a in list) {
			if (a && isSafeName(a.name) && substr(a.name, -length(suffix)) == suffix && isSafeUrl(a.browser_download_url)) {
				assetKind = k;
				assetName = a.name;
				assetUrl = a.browser_download_url;
				break;
			}
		}
		if (assetUrl) break;
	}
}

let hasUpdate = latest ? (cmpSemver(latest, curVer) > 0) : false;

print(sprintf("%J\n", {
	ok: true,
	current: curVer,
	latest: latest || curVer,
	tag: tag,
	has_update: hasUpdate,
	pkg_mgr: mgr,
	asset_kind: assetKind,
	asset_name: assetName,
	asset_url: assetUrl,
	sha256: sha256,
	sums_url: sumsUrl,
	notes: notes,
	published_at: publishedAt,
	release_url: releaseUrl
}));
UCODE_EOF
then
	json_err "Failed to parse GitHub release metadata"
	exit 1
fi

if [ "$ACTION" = "check" ]; then
	cat "$CHECK_JSON"
	exit 0
fi

# ACTION == upgrade: extract fields from CHECK_JSON
UPG_ENV="${TMPDIR_WORK}/upg.env"
"$UCODE_BIN" - "$CHECK_JSON" > "$UPG_ENV" <<'UCODE_EOF'
import { readfile } from 'fs';
let d = json(readfile(ARGV[0]));
function sq(s) { return "'" + replace(s || '', /'/g, "'\\''") + "'"; }
print("CHK_OK=" + (d.ok ? "1" : "0") + "\n");
print("CHK_ERR=" + sq(d.error || '') + "\n");
print("REL_VER=" + sq(d.latest || '') + "\n");
print("ASSET_KIND=" + sq(d.asset_kind || '') + "\n");
print("ASSET_NAME=" + sq(d.asset_name || '') + "\n");
print("ASSET_URL=" + sq(d.asset_url || '') + "\n");
print("ASSET_SHA256=" + sq(d.sha256 || '') + "\n");
print("SUMS_URL=" + sq(d.sums_url || '') + "\n");
UCODE_EOF

# shellcheck disable=SC1090
. "$UPG_ENV"

if [ "$CHK_OK" != "1" ]; then
	json_err "${CHK_ERR:-Release check failed}"
	exit 1
fi

if [ -z "$ASSET_URL" ] || [ -z "$ASSET_NAME" ]; then
	json_err "No compatible release asset found for ${PKG_MGR}"
	exit 1
fi

if [ -z "$ASSET_SHA256" ] && [ -n "$SUMS_URL" ]; then
	SUMS_FILE="${TMPDIR_WORK}/SHA256SUMS"
	if fetch_to "$SUMS_URL" "$SUMS_FILE" 10 2>/dev/null; then
		ASSET_SHA256="$(awk -v name="$ASSET_NAME" '{ sub(/\r$/, ""); if ($2 == name || $2 == ("*" name)) { print tolower($1); exit } }' "$SUMS_FILE")"
	fi
fi

# Fail closed: never install an unverified package as root
case "$ASSET_SHA256" in
	[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f])
		;;
	*)
		json_err "Release missing valid SHA256 checksum for ${ASSET_NAME}"
		exit 1
		;;
esac

PKG_FILE="${TMPDIR_WORK}/${ASSET_NAME}"
if ! fetch_to "$ASSET_URL" "$PKG_FILE" 20 2>/dev/null || [ ! -s "$PKG_FILE" ]; then
	json_err "Failed to download ${ASSET_NAME} from GitHub"
	exit 1
fi

RAW_SHA256="$(sha256_file "$PKG_FILE" 2>/dev/null || true)"
ACTUAL_SHA256="$(printf '%s' "$RAW_SHA256" | tr 'A-F' 'a-f')"
if [ -z "$ACTUAL_SHA256" ] || [ "$ACTUAL_SHA256" != "$ASSET_SHA256" ]; then
	json_err "SHA256 checksum mismatch for ${ASSET_NAME}" "expected=${ASSET_SHA256} actual=${ACTUAL_SHA256}"
	exit 1
fi

LOG_FILE="${TMPDIR_WORK}/install.log"
INSTALL_OK="0"

case "$ASSET_KIND" in
	apk)
		if SOLSTICE_TRAFFIC_UPDATER=1 apk add --allow-untrusted "$PKG_FILE" > "$LOG_FILE" 2>&1; then
			INSTALL_OK="1"
		fi
		;;
	ipk|opkg)
		if SOLSTICE_TRAFFIC_UPDATER=1 opkg install --force-reinstall "$PKG_FILE" > "$LOG_FILE" 2>&1; then
			INSTALL_OK="1"
		fi
		;;
	tar)
		tar_rc=0
		tar -xzf "$PKG_FILE" -C "${ROOT:-/}" > "$LOG_FILE" 2>&1 || tar_rc=$?
		if [ "$tar_rc" -eq 0 ]; then
			if [ -n "$REL_VER" ]; then
				mkdir -p "${ROOT}/usr/share/solstice-traffic"
				printf '%s\n' "$REL_VER" > "${ROOT}/usr/share/solstice-traffic/version"
			fi
			INSTALL_OK="1"
		fi
		;;
	*)
		json_err "Unsupported asset kind: ${ASSET_KIND}"
		exit 1
		;;
esac

if [ "$INSTALL_OK" != "1" ]; then
	LOG_CONTENT="$(tail -n 30 "$LOG_FILE" 2>/dev/null || true)"
	json_err "Package installation failed (${ASSET_KIND})" "$LOG_CONTENT"
	exit 1
fi

if [ -z "$ROOT" ]; then
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache 2>/dev/null || true
	(
		sleep 1
		[ -x /etc/init.d/rpcd ] && /etc/init.d/rpcd reload
		if [ -x /etc/init.d/solstice-traffic ]; then
			/etc/init.d/solstice-traffic enable
			/etc/init.d/solstice-traffic restart
		fi
	) </dev/null >/dev/null 2>&1 &
fi

"$UCODE_BIN" - "$CUR_VER" "$REL_VER" "$ASSET_KIND" "$ASSET_NAME" <<'UCODE_EOF'
let fromVer = ARGV[0], toVer = ARGV[1], kind = ARGV[2], name = ARGV[3];
print(sprintf("%J\n", {
	ok: true,
	from: fromVer,
	to: toVer,
	pkg_mgr: kind,
	asset_name: name
}));
UCODE_EOF
