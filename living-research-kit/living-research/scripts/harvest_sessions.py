#!/usr/bin/env python3
"""Session harvest: catalogue every agent session into the vault. Zero model tokens.

Scans the harness's transcript folder (Claude Code keeps one JSONL per session under
~/.claude/projects/<project>/<session-id>.jsonl), appends one row per NEW session to
Wiki/sessions/session-index.md, logs the run, and drops a report into +Inbox/ that lists
distillation candidates: long sessions, or sessions whose title looks like a decision,
a debugging effort or a design. Distillation itself is the /distill skill's job. This
script only guarantees that nothing ages out unrecorded (transcripts expire after
about 30 days by default).

    python harvest_sessions.py [--vault DIR] [--root DIR] [--dry-run]

The vault is VAULT_PATH, or --vault, or the vault this script lives in
(<vault>/99-Meta/scripts/). Backfill from a backup: --root <backup>/projects
"""
import argparse
import json
import os
import re
import time
from datetime import date
from pathlib import Path

TITLE_KEYS = ("title", "aiTitle", "ai_title", "content", "text")
CANDIDATE_HINT = re.compile(
    r"fix|debug|decid|design|plan|migrat|refactor|architect|root.?cause", re.I)
UUID_RE = re.compile(
    r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
MIN_TURNS = 30

HEADER = """---
title: Session Index
provenance: assisted
verified: false
---

# Session Index

One row per agent session: the permanent record the expiring transcripts roll off into.
Machine-written by harvest_sessions.py; append-only; deduplicated by session id.

| Date | Project | Title | Turns | Session |
|---|---|---|---:|---|
"""


def vault_root(arg):
    if arg:
        return Path(arg)
    if os.environ.get("VAULT_PATH"):
        return Path(os.environ["VAULT_PATH"])
    return Path(__file__).resolve().parents[2]


def parse_session(path):
    sid = path.stem
    project = path.parent.name
    title, start_ts, turns = "", None, 0
    try:
        with path.open(encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if start_ts is None and i < 5:
                    try:
                        start_ts = json.loads(line).get("timestamp") or start_ts
                    except ValueError:
                        pass
                if '"type":"user"' in line or '"type": "user"' in line:
                    turns += 1
                if '"ai-title"' in line:
                    try:
                        ev = json.loads(line)
                        for k in TITLE_KEYS:
                            v = ev.get(k)
                            if isinstance(v, str) and v.strip():
                                title = v.strip()
                                break
                    except ValueError:
                        pass
    except OSError:
        return None
    if isinstance(start_ts, str) and len(start_ts) >= 10:
        day = start_ts[:10]
    else:
        day = time.strftime("%Y-%m-%d", time.localtime(path.stat().st_mtime))
    return {"id": sid, "project": project, "title": title, "turns": turns, "date": day}


def esc(s):
    return s.replace("|", "\\|").replace("\n", " ")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--vault", default=None)
    ap.add_argument("--root", default=str(Path.home() / ".claude" / "projects"))
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    vault = vault_root(a.vault)
    index_note = vault / "Wiki" / "sessions" / "session-index.md"
    wiki_log = vault / "Wiki" / "log.md"
    harvest_log = vault / "99-Meta" / "logs" / "harvest.log"
    inbox = vault / "+Inbox"
    root = Path(a.root)
    if not root.exists():
        raise SystemExit(f"root not found: {root}")

    seen = set(UUID_RE.findall(index_note.read_text(encoding="utf-8"))) \
        if index_note.exists() else set()
    new, scanned = [], 0
    for f in sorted(root.rglob("*.jsonl")):
        if "subagent" in str(f).lower():
            continue
        scanned += 1
        if f.stem in seen:
            continue
        row = parse_session(f)
        if row:
            new.append(row)
    new.sort(key=lambda r: (r["date"], r["project"]))

    today = date.today().isoformat()
    stamp = time.strftime("%Y-%m-%d %H:%M")
    print(f"scanned {scanned} sessions under {root}; {len(new)} new, {len(seen)} known")
    if a.dry_run:
        for r in new:
            print(f"  {r['date']} {r['project']} ({r['turns']} turns) {r['title']}")
        return
    harvest_log.parent.mkdir(parents=True, exist_ok=True)
    if not new:
        with harvest_log.open("a", encoding="utf-8") as fh:
            fh.write(f"{stamp} scanned={scanned} new=0\n")
        return

    index_note.parent.mkdir(parents=True, exist_ok=True)
    if not index_note.exists():
        index_note.write_text(HEADER, encoding="utf-8")
    with index_note.open("a", encoding="utf-8") as fh:
        for r in new:
            fh.write(f"| {r['date']} | {esc(r['project'])} | "
                     f"{esc(r['title']) or '*(untitled)*'} | {r['turns']} | "
                     f"`{r['id']}` |\n")

    if wiki_log.exists():
        with wiki_log.open("a", encoding="utf-8") as fh:
            fh.write(f"## [{today}] ingest | session harvest: {len(new)} new rows "
                     f"({scanned} scanned)\n")

    candidates = [r for r in new
                  if r["turns"] >= MIN_TURNS or CANDIDATE_HINT.search(r["title"] or "")]
    inbox.mkdir(parents=True, exist_ok=True)
    report = inbox / f"session-harvest-{today}-{time.strftime('%H%M')}.md"
    lines = ["---", "title: Session harvest report", "provenance: assisted",
             "verified: false", f"date: {today}", "kind: harvest-report", "---", "",
             f"# Session harvest, {stamp}", "",
             f"{len(new)} new sessions recorded in `Wiki/sessions/session-index.md`. "
             f"Distillation candidates ({len(candidates)}):", ""]
    for r in candidates:
        lines.append(f"- `{r['id']}` {r['date']} **{esc(r['project'])}** "
                     f"({r['turns']} turns) {esc(r['title']) or '*(untitled)*'}")
    lines += ["", "Next: run /distill. It reads this report, writes one session note per "
              "session, and deletes the report when the notes have landed."]
    report.write_text("\n".join(lines) + "\n", encoding="utf-8")

    with harvest_log.open("a", encoding="utf-8") as fh:
        fh.write(f"{stamp} scanned={scanned} new={len(new)} candidates={len(candidates)}\n")
    print(f"appended {len(new)} rows; {len(candidates)} candidates -> {report.name}")


if __name__ == "__main__":
    main()
