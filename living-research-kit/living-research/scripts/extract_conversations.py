#!/usr/bin/env python3
"""Extract claude.ai conversations from a data-export zip into Raw/.

Copies conversations.json byte-exact (the immutable source), then derives one markdown
transcript per conversation so BM25 can index it (the index reads md/txt, not json).
Derived files carry frontmatter and are regenerable from the json, which stays the source
of truth. The chat export is often the densest material a vault starts with: every
question the owner has asked an assistant, with its answer.

    python extract_conversations.py <export.zip> [--vault DIR] [--exclude word,word]

--exclude drops conversations whose title contains any of the words (other people's work).
Schema notes: read content[] blocks, never the top-level text field (empty in real exports);
attachments keep extracted_content for non-PDF uploads.
"""
import argparse
import json
import os
import re
import sys
import zipfile
from pathlib import Path

ATTACH_CAP = 50_000  # chars of extracted_content kept per attachment


def slug(name, maxlen=50):
    s = re.sub(r"[^\w\s-]", "", name or "untitled").strip().lower()
    s = re.sub(r"[\s_]+", "-", s)
    return (s[:maxlen].rstrip("-")) or "untitled"


def block_text(msg):
    parts = []
    for blk in msg.get("content") or []:
        if blk.get("type") == "text" and blk.get("text"):
            parts.append(blk["text"])
    return "\n\n".join(parts)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("zip", type=Path)
    ap.add_argument("--vault", default=os.environ.get("VAULT_PATH")
                    or str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--exclude", default="")
    a = ap.parse_args()
    exclude = [w.strip().lower() for w in a.exclude.split(",") if w.strip()]
    out_json = Path(a.vault) / "Raw" / "claude-export"
    out_md = out_json / "conversations"
    out_md.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(a.zip) as z:
        name = next((n for n in z.namelist() if n.endswith("conversations.json")), None)
        if not name:
            sys.exit("conversations.json not in zip")
        raw = z.read(name)
        (out_json / "conversations.json").write_bytes(raw)
    convs = json.loads(raw.decode("utf-8"))
    written, empty, skipped, seen_names = 0, 0, 0, {}
    for c in convs:
        title = (c.get("name") or "").strip() or "untitled"
        if any(w in title.lower() for w in exclude):
            skipped += 1
            continue
        created = (c.get("created_at") or "")[:10] or "unknown"
        msgs = c.get("chat_messages") or []
        base = f"{created}-{slug(title)}"
        n = seen_names.get(base, 0)
        seen_names[base] = n + 1
        fname = f"{base}.md" if n == 0 else f"{base}-{n + 1}.md"
        lines = ["---",
                 f'title: "{title.replace(chr(34), chr(39))}"',
                 f"created: {created}",
                 f"conversation_id: {c.get('uuid', 'unknown')}",
                 "provenance: assisted",
                 "verified: false",
                 "kind: conversation",
                 "---", "",
                 f"# {title}", "",
                 f"Assistant conversation, {len(msgs)} messages. Derived from "
                 f"`../conversations.json` (source of truth); regenerable.", ""]
        if not msgs:
            lines.append("*(exported with zero messages: known export loss)*")
            empty += 1
        for m in msgs:
            who = "Human" if (m.get("sender") == "human") else "Assistant"
            text = block_text(m)
            if not text.strip():
                continue
            lines += [f"## {who}", "", text, ""]
            for att in m.get("attachments") or []:
                fn = att.get("file_name", "attachment")
                ec = att.get("extracted_content") or ""
                if ec:
                    clip = ec[:ATTACH_CAP]
                    note = "" if len(ec) <= ATTACH_CAP else \
                        f"\n\n*(truncated: {len(ec):,} chars total)*"
                    lines += [f"### attachment: {fn}", "", "```", clip + note, "```", ""]
                else:
                    lines += [f"*(attachment, content not exported: {fn})*", ""]
        (out_md / fname).write_text("\n".join(lines), encoding="utf-8")
        written += 1
    print(f"conversations.json ({len(raw):,} bytes) byte-exact; "
          f"{written} transcripts written ({empty} empty, {skipped} excluded)")


if __name__ == "__main__":
    main()
