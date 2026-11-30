#!/usr/bin/env python3
"""Deterministic receipt resolution for distilled notes. Zero model tokens.

A receipt is (a) a session id anywhere in the note (every uuid-shaped string is asserted
to be catalogued in Wiki/sessions/session-index.md, which over-checks on purpose: an
invented id used as illustration fails the note), or (b) an absolute path in a backtick
span, which must exist on disk. A note citing neither fails. Exit 0 means receipts exist
AND resolve. Whether a receipt SUPPORTS its claim stays a judgment for the supervisor
and the owner.

    python receipts_check.py <note.md>

Environment: VAULT_PATH (default: the vault this script lives in), TRANSCRIPT_ARCHIVE
(default ~/.claude/transcript-archive), CLAUDE_PROJECTS (default ~/.claude/projects).
"""
import os
import re
import shutil
import sys
from pathlib import Path

VAULT = Path(os.environ.get("VAULT_PATH") or Path(__file__).resolve().parents[2])
INDEX_NOTE = VAULT / "Wiki" / "sessions" / "session-index.md"
ARCHIVE = Path(os.environ.get("TRANSCRIPT_ARCHIVE")
               or (Path.home() / ".claude" / "transcript-archive"))
PROJECTS = Path(os.environ.get("CLAUDE_PROJECTS") or (Path.home() / ".claude" / "projects"))
UUID_RE = re.compile(
    r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
# Windows drive paths (either slash) or POSIX absolute paths, in backticks, with an extension.
PATH_RE = re.compile(r"`((?:[A-Za-z]:[\\/]|/)[^`]+?\.\w{1,6})`")


def check(text: str) -> list[str]:
    errors = []
    known = set(UUID_RE.findall(INDEX_NOTE.read_text(encoding="utf-8"))) \
        if INDEX_NOTE.exists() else set()
    sids = set(UUID_RE.findall(text))
    paths = set(PATH_RE.findall(text))
    if not sids and not paths:
        return ["no receipts found: a distilled note must cite at least one "
                "session id or source path"]
    for sid in sids:
        if sid not in known:
            errors.append(f"uncatalogued session id: {sid}")
    for raw in paths:
        p = Path(raw)
        if not p.exists():
            hint = " (run archive_transcript first?)" if ARCHIVE in p.parents else ""
            errors.append(f"missing path: {raw}{hint}")
    return sorted(errors)


def archive_transcript(session_id: str) -> Path:
    """Copy a live transcript into the archive so a note's receipt outlives expiry."""
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    dest = ARCHIVE / f"{session_id}.jsonl"
    if dest.exists():
        return dest
    hits = list(PROJECTS.rglob(f"{session_id}.jsonl"))
    if not hits:
        raise FileNotFoundError(f"no live transcript for {session_id}")
    shutil.copy2(hits[0], dest)
    return dest


def main():
    text = Path(sys.argv[1]).read_text(encoding="utf-8")
    errors = check(text)
    for e in errors:
        print(f"FAIL {e}")
    if not errors:
        print("receipts: all resolve")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
