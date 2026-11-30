#!/usr/bin/env python3
"""UserPromptSubmit hook — the always-on half of vault recall.

Claude Code pipes the submitted prompt in as JSON; this returns up to five candidate
notes as `additionalContext`, so the agent sees relevant prior work before it answers.
No model decides whether to search, which is the point: agents told "search the vault
first" mostly don't, and grep the files instead.

Contract with the harness:
  * ALWAYS exit 0. A hook that errors blocks the prompt; recall failing silently is
    strictly better than the session failing loudly.
  * Print nothing when there is nothing worth saying — no header, no "0 results".
"""
import io
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

MIN_PROMPT_CHARS = 25      # "yes", "continue", "go on" carry no retrieval signal
MAX_CANDIDATES = 5


def emit(context):
    if context:
        json.dump({"hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": context,
        }}, sys.stdout)
    sys.exit(0)


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:
        emit(None)

    prompt = (payload.get("prompt") or "").strip()
    if len(prompt) < MIN_PROMPT_CHARS or prompt.startswith("/"):
        emit(None)         # slash commands are harness verbs, not questions

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import vault_index as vi
        buf = io.StringIO()
        with redirect_stdout(buf):
            # refresh on: the index rebuilds itself (about a second) when notes changed.
            # If your vault is huge or something rewrites it constantly, pass True here
            # and rebuild on a schedule instead.
            vi.slate(prompt, MAX_CANDIDATES, None, False, True)
        out = buf.getvalue()
        data = json.loads(out[out.find("{"):])   # a rebuild prints a status line first
    except BaseException:                        # SystemExit too: no index, no FTS5
        emit(None)

    rows = data.get("results") or []
    if not rows:
        emit(None)

    lines = [
        f"Possibly-relevant notes from the vault ({vi.VAULT.as_posix()}), surfaced",
        "automatically by keyword search + link expansion. NOT vetted for relevance —",
        "`matched:` says why each surfaced, so discard the ones that drifted. Read only",
        "what the task needs. Absence here is not evidence: grep before claiming none.",
        "",
    ]
    for r in rows:
        lines.append(f"- {r['path']}")
        if r.get("title"):
            lines.append(f"    {r['title']}")
        if r.get("facts"):
            lines.append(f"    {r['facts']}")
        lines.append(f"    matched: {', '.join(r.get('matched') or [])}")
    emit("\n".join(lines))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except BaseException:
        sys.exit(0)          # belt and braces: never block a prompt
