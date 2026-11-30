#!/usr/bin/env python3
"""Self-check: builds a throwaway vault, installs the scripts into it the same way the
setup does, and exercises build / query / slate / ignore.txt / the hook end to end.

    python test_vault_recall.py        -> prints "ok" or fails on an assert
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def run(script, *args, stdin=None):
    r = subprocess.run([sys.executable, str(script), *args], input=stdin,
                       capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout


def main():
    with tempfile.TemporaryDirectory() as tmp:
        vault = Path(tmp) / "Vault"
        tools = vault / ".vault-recall"
        tools.mkdir(parents=True)
        for f in ("vault_index.py", "recall_hook.py"):
            shutil.copy(HERE / f, tools / f)
        notes = {
            "Wiki/Sourdough.md": "---\ntitle: Sourdough hydration\nprovenance: authored\n"
                                 "verified: true\n---\nHigh hydration loaves need a stronger "
                                 "levain. See [[Levain]].\n",
            "Wiki/Levain.md": "# Levain\nFeed the starter 1:5:5 the night before baking.\n",
            "Raw/marathon-log.md": "# Long run\nTwenty miles, negative split, felt strong.\n",
            "Private/diary.md": "# Secret\nsourdough sourdough sourdough confession\n",
            ".obsidian/workspace.md": "sourdough in an app folder\n",
        }
        for rel, text in notes.items():
            p = vault / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding="utf-8")
        (tools / "ignore.txt").write_text("# private\nPrivate\n", encoding="utf-8")
        vi = tools / "vault_index.py"

        code, out = run(vi, "build")
        assert code == 0 and "indexed 3 notes" in out, out          # Private + .obsidian skipped

        code, out = run(vi, "query", "sourdough")
        assert "Wiki/Sourdough.md" in out and "Private" not in out, out

        code, out = run(vi, "slate", "why are my sourdough loaves dense lately?", "--json")
        res = json.loads(out)["results"]
        paths = [r["path"] for r in res]
        assert "Wiki/Sourdough.md" in paths, paths
        assert "Wiki/Levain.md" in paths, paths                     # reached via [[Levain]]
        assert all(not p.startswith("Private/") for p in paths), paths
        top = next(r for r in res if r["path"] == "Wiki/Sourdough.md")
        assert "provenance: authored" in top["facts"], top

        # a new note makes the index stale; the next query rebuilds and finds it
        (vault / "Wiki/Baguette.md").write_text("# Baguette\npoolish overnight\n",
                                                encoding="utf-8")
        code, out = run(vi, "query", "poolish")
        assert "Wiki/Baguette.md" in out, out

        hook = tools / "recall_hook.py"
        payload = json.dumps({"prompt": "my sourdough came out dense again, what did I learn about levain?"})
        code, out = run(hook, stdin=payload)
        assert code == 0, code
        ctx = json.loads(out)["hookSpecificOutput"]["additionalContext"]
        assert "Wiki/Sourdough.md" in ctx, ctx

        code, out = run(hook, stdin=json.dumps({"prompt": "yes"}))   # too short: silent
        assert code == 0 and out == "", out
        code, out = run(hook, stdin="not json")                       # garbage: silent, exit 0
        assert code == 0 and out == "", out
    print("ok")


if __name__ == "__main__":
    main()
