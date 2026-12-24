#!/usr/bin/env python3
"""Build standalone overlay tarball, opkg .ipk package, and release metadata for luci-app-solstice-traffic."""
import argparse
import hashlib
import io
import json
import re
import tarfile
from pathlib import Path

base = Path(__file__).resolve().parents[1]
makefile = (base / 'Makefile').read_text(encoding='utf-8')
m_ver = re.search(r'^PKG_VERSION:=([^\s]+)', makefile, re.MULTILINE)
m_rel = re.search(r'^PKG_RELEASE:=([^\s]+)', makefile, re.MULTILINE)
default_version = m_ver.group(1) if m_ver else '0.1.0'
pkg_release = m_rel.group(1) if m_rel else '1'

parser = argparse.ArgumentParser(description='Package luci-app-solstice-traffic overlay tarball and .ipk.')
parser.add_argument('--version', default=default_version, help='Override package version (defaults to Makefile PKG_VERSION)')
parser.add_argument('--ipk', action='store_true', help='Also build OpenWrt opkg-compatible .ipk package')
parser.add_argument('--release-meta', action='store_true', help='Also generate dist/SHA256SUMS and dist/latest.json')
parser.add_argument('--notes', default='', help='Release notes string for latest.json')
args = parser.parse_args()

version = args.version.lstrip('v')

dist = base / 'dist'
dist.mkdir(exist_ok=True)
target_tar = dist / f'luci-app-solstice-traffic-{version}.tar.gz'
target_ipk = dist / f'luci-app-solstice-traffic_{version}-{pkg_release}_all.ipk'

mappings = [
    ('htdocs', 'www'),
    ('root', ''),
]


def write_overlay_tar(tar_obj: tarfile.TarFile, dot_prefix: bool = False) -> int:
    seen_dirs = set()
    installed_bytes = 0
    for src, dst in mappings:
        root = base / src
        if not root.exists():
            continue
        for path in sorted(root.rglob('*')):
            if not path.is_file() or path.name.startswith('.'):
                continue
            assert not path.is_symlink()
            rel_path = Path(dst) / path.relative_to(root) if dst else path.relative_to(root)
            for parent in reversed(rel_path.parents):
                p_str = str(parent)
                if p_str in ('', '.') or p_str in seen_dirs:
                    continue
                seen_dirs.add(p_str)
                d_name = f'./{p_str}' if dot_prefix else p_str
                dinfo = tarfile.TarInfo(d_name)
                dinfo.type = tarfile.DIRTYPE
                dinfo.mode = 0o755
                dinfo.uid = 0
                dinfo.gid = 0
                dinfo.uname = 'root'
                dinfo.gname = 'root'
                tar_obj.addfile(dinfo)
            rel = str(rel_path)
            name = f'./{rel}' if dot_prefix else rel
            info = tarfile.TarInfo(name)
            is_exec = 'init.d/' in rel or 'libexec/' in rel
            info.mode = 0o755 if is_exec else 0o644
            info.uid = 0
            info.gid = 0
            info.uname = 'root'
            info.gname = 'root'
            st = path.stat()
            if rel == 'usr/share/solstice-traffic/version':
                ver_bytes = (version + '\n').encode('utf-8')
                info.size = len(ver_bytes)
                info.mtime = int(st.st_mtime)
                installed_bytes += len(ver_bytes)
                tar_obj.addfile(info, io.BytesIO(ver_bytes))
            else:
                info.size = st.st_size
                info.mtime = int(st.st_mtime)
                installed_bytes += st.st_size
                with path.open('rb') as data:
                    tar_obj.addfile(info, data)
    return installed_bytes


def add_bytes(tar_obj: tarfile.TarFile, name: str, payload: bytes, mode: int = 0o644) -> None:
    info = tarfile.TarInfo(name)
    info.mode = mode
    info.uid = 0
    info.gid = 0
    info.uname = 'root'
    info.gname = 'root'
    info.size = len(payload)
    tar_obj.addfile(info, io.BytesIO(payload))


def extract_make_block(text: str, block_name: str) -> str:
    pat = rf'^define\s+{re.escape(block_name)}\s*\n(.*?)^endef\b'
    m = re.search(pat, text, re.MULTILINE | re.DOTALL)
    if not m:
        return ''
    return m.group(1).replace('$$', '$')


with tarfile.open(target_tar, 'w:gz', format=tarfile.USTAR_FORMAT) as out:
    installed_size = write_overlay_tar(out, dot_prefix=False)
print(target_tar)

if args.ipk:
    data_buf = io.BytesIO()
    with tarfile.open(fileobj=data_buf, mode='w:gz', format=tarfile.GNU_FORMAT) as data_tar:
        installed_size = write_overlay_tar(data_tar, dot_prefix=True)
    data_bytes = data_buf.getvalue()

    control_txt = (
        f"Package: luci-app-solstice-traffic\n"
        f"Version: {version}-{pkg_release}\n"
        f"Depends: libc, luci-base, nftables-json, ucode, ucode-mod-fs, ucode-mod-uci, rpcd-mod-ucode\n"
        f"Section: luci\n"
        f"Architecture: all\n"
        f"Installed-Size: {installed_size}\n"
        f"License: Apache-2.0\n"
        f"Description: Solstice Traffic - kernel-accurate direct/proxy/device traffic monitor\n"
    ).encode('utf-8')
    postinst_txt = extract_make_block(makefile, 'Package/luci-app-solstice-traffic/postinst').encode('utf-8')
    prerm_txt = extract_make_block(makefile, 'Package/luci-app-solstice-traffic/prerm').encode('utf-8')

    ctrl_buf = io.BytesIO()
    with tarfile.open(fileobj=ctrl_buf, mode='w:gz', format=tarfile.GNU_FORMAT) as ctrl_tar:
        add_bytes(ctrl_tar, './control', control_txt, 0o644)
        if postinst_txt.strip():
            add_bytes(ctrl_tar, './postinst', postinst_txt, 0o755)
        if prerm_txt.strip():
            add_bytes(ctrl_tar, './prerm', prerm_txt, 0o755)
    ctrl_bytes = ctrl_buf.getvalue()

    with tarfile.open(target_ipk, 'w:gz', format=tarfile.GNU_FORMAT) as ipk_tar:
        add_bytes(ipk_tar, './debian-binary', b'2.0\n', 0o644)
        add_bytes(ipk_tar, './data.tar.gz', data_bytes, 0o644)
        add_bytes(ipk_tar, './control.tar.gz', ctrl_bytes, 0o644)
    print(target_ipk)

if args.release_meta:
    def sha256_of(p: Path) -> str:
        h = hashlib.sha256()
        with p.open('rb') as f:
            for chunk in iter(lambda: f.read(65536), b''):
                h.update(chunk)
        return h.hexdigest()

    assets = {}
    sums = []
    candidates = [
        ('ipk', [target_ipk] if target_ipk.exists() else sorted(dist.glob(f'luci-app-solstice-traffic_{version}-*_all.ipk'))),
        ('apk', sorted(dist.glob(f'luci-app-solstice-traffic-{version}-r*.apk'))),
        ('tar', [target_tar] if target_tar.exists() else []),
    ]
    for key, matches in candidates:
        if matches:
            p = matches[0]
            digest = sha256_of(p)
            assets[key] = {'name': p.name, 'sha256': digest}
            sums.append(f'{digest}  {p.name}')

    (dist / 'SHA256SUMS').write_text('\n'.join(sums) + ('\n' if sums else ''), encoding='utf-8')
    meta = {
        'version': version,
        'tag': f'v{version}',
        'notes': args.notes,
        'assets': assets,
    }
    (dist / 'latest.json').write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(dist / 'latest.json')
