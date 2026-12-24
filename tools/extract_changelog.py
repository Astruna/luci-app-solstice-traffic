#!/usr/bin/env python3
"""Extract release notes for a given version (or [Unreleased]) from CHANGELOG.md."""
import argparse
import re
from pathlib import Path

parser = argparse.ArgumentParser(description='Extract version section from CHANGELOG.md')
parser.add_argument('--changelog', default='CHANGELOG.md', help='Path to CHANGELOG.md')
parser.add_argument('--version', required=True, help='Target version (e.g. 1.0 or v1.0-rc1)')
parser.add_argument('--out', default='', help='Optional output file path')
args = parser.parse_args()

p = Path(args.changelog)
if not p.is_file():
    if args.out:
        Path(args.out).write_text('', encoding='utf-8')
    raise SystemExit(0)

text = p.read_text(encoding='utf-8')
ver = args.version.strip().lstrip('vV')

sections = []
matches = list(re.finditer(r'^##\s+(.+?)\s*$', text, re.MULTILINE))
for i, m in enumerate(matches):
    title = m.group(1).strip()
    start = m.end()
    end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
    body = text[start:end].strip()
    sections.append((title, body))


def find_section(pred):
    for title, body in sections:
        if pred(title) and body:
            return body
    return ''


ver_re = re.compile(rf'^\[?v?{re.escape(ver)}\]?(?:\s|$|\()', re.IGNORECASE)
notes = find_section(lambda t: bool(ver_re.match(t)))

if not notes and '-' in ver:
    notes = find_section(lambda t: 'unreleased' in t.lower())
    if not notes:
        base_ver = ver.split('-', 1)[0]
        base_re = re.compile(rf'^\[?v?{re.escape(base_ver)}(?:-[A-Za-z0-9._-]+)?\]?(?:\s|$|\()', re.IGNORECASE)
        notes = find_section(lambda t: bool(base_re.match(t)))

if args.out:
    Path(args.out).write_text((notes + '\n') if notes else '', encoding='utf-8')
else:
    print(notes)
