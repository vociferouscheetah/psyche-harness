#!/usr/bin/env python3
"""Extract memories.json and Design Component artifacts from a claude.ai data-export zip.

Pulls memories.json byte-exact into Raw/claude-export/ (the assistant's own memory of
the owner is dense, first-tier material), and reconstructs design artifacts (*.dc.html)
from design_chats/: each design lives as a dc_write tool call followed by
dc_html_str_replace revisions applied in document order.

    python extract_export.py <export.zip> [--vault DIR] [--exclude word,word]

--exclude drops chats and files whose name contains any of the words (other people's work).
Idempotent: re-running overwrites the same outputs from the same zip.
"""
import argparse
import json
import os
import zipfile
from pathlib import Path


def walk_tool_uses(node, out):
    if isinstance(node, dict):
        if "input" in node and isinstance(node.get("input"), dict) and node.get("name"):
            out.append((node["name"], node["input"]))
        for v in node.values():
            walk_tool_uses(v, out)
    elif isinstance(node, list):
        for v in node:
            walk_tool_uses(v, out)


def ordered_strings(inp):
    vals = []
    for k in sorted(inp):
        if k.endswith("filename"):
            continue
        v = inp[k]
        if isinstance(v, str):
            vals.append((k, v))
    return vals


def reconstruct(chat_json):
    calls = []
    walk_tool_uses(chat_json, calls)
    docs = {}
    for name, inp in calls:
        fname = next((v for k, v in inp.items()
                      if k.endswith("filename") and isinstance(v, str)), None)
        if name == "dc_write":
            html = next((v for k, v in sorted(inp.items())
                         if "html" in k and isinstance(v, str)), None)
            if fname and html is not None:
                docs[fname] = html
        elif name == "dc_html_str_replace" and fname and fname in docs:
            strs = [v for _, v in ordered_strings(inp)]
            if len(strs) >= 2:
                old, new = strs[0], strs[1]
                if old in docs[fname]:
                    docs[fname] = docs[fname].replace(old, new, 1)
                else:
                    print(f"  WARN: str_replace miss in {fname} "
                          f"(old str {len(old)} chars not found)")
    return docs


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("zip", type=Path)
    ap.add_argument("--vault", default=os.environ.get("VAULT_PATH")
                    or str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--exclude", default="")
    a = ap.parse_args()
    exclude = [w.strip().lower() for w in a.exclude.split(",") if w.strip()]
    out_export = Path(a.vault) / "Raw" / "claude-export"
    out_design = out_export / "design"
    out_design.mkdir(parents=True, exist_ok=True)
    written = []
    with zipfile.ZipFile(a.zip) as z:
        names = z.namelist()
        mem = [n for n in names if n.endswith("memories.json")]
        if mem:
            data = z.read(mem[0])
            (out_export / "memories.json").write_bytes(data)
            written.append(f"memories.json ({len(data):,} bytes, byte-exact)")
        else:
            print("WARN: memories.json not found in zip")
        for n in sorted(names):
            if "design_chats" not in n or not n.endswith(".json"):
                continue
            if any(x in n.lower() for x in exclude):
                print(f"  excluded: {n}")
                continue
            try:
                chat = json.loads(z.read(n).decode("utf-8"))
            except ValueError as e:
                print(f"  WARN: cannot parse {n}: {e}")
                continue
            docs = reconstruct(chat)
            if not docs:
                print(f"  WARN: no dc_write found in {n}")
            for fname, html in docs.items():
                if any(x in fname.lower() for x in exclude):
                    print(f"  excluded: {fname}")
                    continue
                safe = Path(fname).name
                (out_design / safe).write_text(html, encoding="utf-8")
                written.append(f"design/{safe} ({len(html):,} chars)")
    print("extracted into Raw/claude-export/:")
    for w in written:
        print("  " + w)


if __name__ == "__main__":
    main()
