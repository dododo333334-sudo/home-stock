#!/usr/bin/env python3
"""Static-site dead code check: JS functions never referenced, CSS classes never used in JS/HTML.
usage: dead_code.py <repo-dir>   (exit 1 when anything is dead)
A class counts as used when its name (or its '-'/'_'-delimited prefix, for dynamic class names) appears in a JS/HTML string."""
import re, sys
from pathlib import Path
root = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
files = [p for p in root.rglob("*") if p.is_file() and ".git" not in p.parts]
js = {p: p.read_text(errors="ignore") for p in files if p.suffix == ".js"}
html = {p: p.read_text(errors="ignore") for p in files if p.suffix in (".html",)}
css = {p: p.read_text(errors="ignore") for p in files if p.suffix == ".css"}
code = "\n".join(list(js.values()) + list(html.values()))
bad = []
for p, t in js.items():
    for m in re.finditer(r"^\s*(?:async\s+)?function\s+(\w+)\s*\(", t, re.M):
        n = m.group(1)
        total = len(re.findall(r"\b%s\b" % re.escape(n), code))
        if total < 2 and not re.search(r"onclick=[\"'][^\"']*\b%s\b" % n, code):
            bad.append(f"{p.relative_to(root)}: function {n}() is never called: delete it")
for p, t in css.items():
    stripped = re.sub(r"/\*.*?\*/|url\([^)]*\)|\"[^\"]*\"|'[^']*'", "", t, flags=re.S)
    seen = set()
    for c in re.findall(r"\.(-?[A-Za-z_][\w-]*)", stripped):
        if c in seen or re.fullmatch(r"\d.*", c): continue
        seen.add(c)
        if c in code: continue
        prefix = re.split(r"[-_]", c)[0] + "-"
        if re.search(r"[\"'`]%s" % re.escape(prefix), code) and len(prefix) > 3 and re.search(r"[\"'`]%s[\"'`]?\s*\+|%s\$\{" % (re.escape(prefix), re.escape(prefix)), code): continue
        bad.append(f"{p.relative_to(root)}: .{c} is not used by any JS/HTML: delete the rule")
print("\n".join(bad) or "ok"); sys.exit(1 if bad else 0)
