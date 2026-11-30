#!/usr/bin/env python3
"""The slate check: does auto-recall still surface the right notes for real prompts?

Reads slate_prompts.jsonl next to this script, one JSON object per line:
    {"prompt": "<a real development prompt>", "expect": ["<vault-relative path prefix>", ...]}
and runs the vault index's `slate` on each. A prompt passes when any expected prefix matches
one of the top-N paths. Prints hits/total and, per miss, what surfaced instead. Run it when
the index script, the recall hook or a corpus changes, and once at the end of every
distillation. Not nightly: a check belongs to a change.

    python slate_check.py [--index PATH] [--prompts FILE] [-n 5]

--index defaults to VAULT_INDEX_SCRIPT, else <vault>/.vault-recall/vault_index.py (the
Vault Recall Kit's location). The prompts file holds no answers, only paths, so it can live
beside this script inside the vault; .jsonl is not indexed.
"""
import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


def default_index():
    env = os.environ.get("VAULT_INDEX_SCRIPT")
    if env:
        return Path(env)
    vault = Path(os.environ.get("VAULT_PATH") or Path(__file__).resolve().parents[2])
    return vault / ".vault-recall" / "vault_index.py"


def slate_paths(index: Path, prompt: str, n: int) -> list[str]:
    cmd = [sys.executable, str(index), "slate", prompt, "-n", str(n), "--json", "--no-refresh"]
    out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                         errors="replace")
    if out.returncode != 0:
        raise RuntimeError(out.stderr.strip()[-300:] or "slate failed")
    data = json.loads(out.stdout or "{}")
    rows = data.get("results") or []
    return [str(r.get("path") or r.get("file") or "") for r in rows if isinstance(r, dict)]


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--index", default=str(default_index()))
    ap.add_argument("--prompts", default=str(Path(__file__).with_name("slate_prompts.jsonl")))
    ap.add_argument("-n", type=int, default=5)
    a = ap.parse_args()
    index = Path(a.index)
    if not index.is_file():
        raise SystemExit(f"index script not found: {index}")
    cases = []
    for line in Path(a.prompts).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            cases.append(json.loads(line))
    if not cases:
        raise SystemExit("no prompts to check")

    hits = 0
    for case in cases:
        prompt, expect = case["prompt"], case.get("expect") or []
        try:
            paths = slate_paths(index, prompt, a.n)
        except Exception as exc:  # noqa: BLE001
            print(f"ERROR  {prompt[:60]!r}: {exc}")
            continue
        norm = [p.replace("\\", "/").lower() for p in paths]
        ok = any(any(p.startswith(e.replace("\\", "/").lower()) for p in norm) for e in expect)
        hits += ok
        if ok:
            print(f"hit    {prompt[:60]!r}")
        else:
            print(f"MISS   {prompt[:60]!r}")
            print(f"       expected one of: {expect}")
            print(f"       surfaced: {paths or '(nothing)'}")

    # edge cases must never crash the hook's path
    for bad in ("", "   ", "!!!", "a an the"):
        try:
            slate_paths(index, bad, a.n)
        except Exception as exc:  # noqa: BLE001
            print(f"ERROR  edge case {bad!r} raised {type(exc).__name__}: {exc}")

    print(f"\nslate hit rate: {hits}/{len(cases)}")
    sys.exit(0 if hits == len(cases) else 1)


if __name__ == "__main__":
    main()
