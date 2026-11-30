#!/usr/bin/env python3
"""Deterministic text-only view of an agent session transcript (Claude Code JSONL).

Distillation workers read this view, not the raw transcript: prompts, assistant text and
tool names survive, tool results are dropped. That cuts worker input five to ten times
and costs zero model tokens.

    python extract_transcript.py <session.jsonl> [--max-chars 200000]

Longer than the budget: keeps the first 30% and the last 70% of the budget and marks the
gap, so a worker always sees how the session started and how it ended.
"""
import argparse
import json
import sys
from pathlib import Path

HINT_KEYS = ("command", "file_path", "pattern", "prompt", "skill")


def elide(text: str, max_chars: int) -> str:
    """Keep the first 30% and last 70% of a positive budget, marking the gap.

    Raises ValueError on a non-positive budget: text[-0:] is the whole string, so a zero
    budget would silently return everything it was asked to cut.
    """
    if max_chars <= 0:
        raise ValueError(f"max_chars must be positive, got {max_chars}")
    if len(text) <= max_chars:
        return text
    head = int(max_chars * 0.3)
    tail = max_chars - head
    omitted = len(text) - head - tail
    return (text[:head] + f"\n\n[... {omitted} chars omitted ...]\n\n" + text[-tail:])


def extract(path: Path, max_chars: int = 200000) -> str:
    out = []
    # split("\n"), not splitlines(): the latter also breaks on U+2028/U+2029/U+0085, which
    # JSON writers leave raw inside strings; both halves would then fail to parse and the
    # turn would vanish silently. A trailing \r is tolerated by json.loads.
    for line in path.read_text(encoding="utf-8", errors="replace").split("\n"):
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        msg = ev.get("message") or {}
        role = msg.get("role")
        content = msg.get("content")
        if isinstance(content, str):  # plain human turns are stored as a bare string
            content = [{"type": "text", "text": content}]
        if role not in ("user", "assistant") or not isinstance(content, list):
            continue
        parts = []
        for c in content:
            t = c.get("type")
            if t == "text" and c.get("text", "").strip():
                parts.append(c["text"].strip())
            elif t == "tool_use":
                inp = c.get("input") or {}
                hint = next((str(inp[k]) for k in HINT_KEYS if inp.get(k)), "")
                hint = " ".join(hint.split())[:80]
                parts.append(f"[tool: {c.get('name', '?')} {hint}]".rstrip())
            # tool_result bodies are deliberately dropped
        if parts:
            ts = (ev.get("timestamp") or "")[:16]
            out.append(f"## {role.upper()} {ts}\n" + "\n".join(parts))
    return elide("\n\n".join(out), max_chars)


def main():
    # A redirected stdout falls back to the locale codec (cp1252 on Windows) and dies on
    # the first non-ASCII character, leaving a 0-byte view.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("jsonl", type=Path)
    ap.add_argument("--max-chars", type=int, default=200000)
    a = ap.parse_args()
    print(extract(a.jsonl, a.max_chars))


if __name__ == "__main__":
    main()
