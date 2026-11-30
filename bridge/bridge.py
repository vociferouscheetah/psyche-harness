#!/usr/bin/env python3
"""Psyche — the Bridge. Claude Code sessions -> vault markdown.

The fleet board's state IS vault markdown. This poller is the only thing that
writes it; stop Psyche and the board survives in the vault.

WHAT IT READS
-------------
1. `claude agents --json --all` — the supervisor's own view. Two record shapes
   share the stream: background agents carry `id`/`state`, interactive ones
   carry `pid`/`status`. Both carry `sessionId`, `cwd`, `startedAt`, `name`.
   The command is optional: if the CLI is absent, times out or prints
   something that isn't JSON, the transcript scan alone still produces a board.
2. `~/.claude/projects/**/*.jsonl` — the transcripts. mtime is the liveness
   signal (a session younger than LIVE_WINDOW is live). Paths containing
   "subagent" are skipped: a subagent is not a session, it is a turn inside
   one, and counting them would make one session look like twelve.

Transcripts run to tens of megabytes, so they are never read whole — a head
slice gives the start time, a tail slice gives last activity and the most
recent `ai-title`. Prompt and message text is never copied into a note: the
`ai-title` — a model-written one-line summary, capped at TITLE_MAX — is the
sole transcript-derived content a note carries. Everything else is machine
state, and the transcript stays the single source for what was actually said.

WHAT IT WRITES  (the only paths it may touch in the vault)
----------------------------------------------------------
- `Wiki/sessions/live/<session-id>.md` — one note per session active or seen in
  the last 24h. Notes are pruned once their last activity is 7 days old.
- `Wiki/sessions/fleet.base` — the Obsidian Base that renders those notes.

BYTE-STABILITY IS A FEATURE, NOT A DETAIL
-----------------------------------------
This runs every 60 seconds against a git-versioned vault with a nightly
autocommit. A note therefore carries NO generation timestamp, no relative time
("3 minutes ago") and no ordering that depends on the clock — every field is a
function of the transcript alone. Nothing changed in a session => the rendered
bytes are identical => the file is not rewritten at all. The vault's history
records session activity, not the fact that a poller ran.

    python bridge/bridge.py [--dry-run] [--json] [--quiet]

Registered as scheduled task 'Psyche-Bridge', every 1 minute, StartWhenAvailable.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

# --------------------------------------------------------------------------
# configuration — no path depends on the cwd; a scheduled task has none.
# The vault is the first one in psyche.config.json ($PSYCHE_CONFIG, else the
# repo's), a relative path resolved against the config file's folder as
# server/src/config.js does; $PSYCHE_VAULT overrides it.
# --------------------------------------------------------------------------


def configured_vault() -> Path:
    config = os.path.abspath(os.environ.get("PSYCHE_CONFIG")
                             or Path(__file__).resolve().parent.parent / "psyche.config.json")
    with open(config, encoding="utf-8") as fh:
        vault = json.load(fh)["vaults"][0]["path"]
    return Path(os.path.abspath(os.path.join(os.path.dirname(config), vault)))


VAULT = Path(os.environ["PSYCHE_VAULT"]) if "PSYCHE_VAULT" in os.environ else configured_vault()
VAULT_NAME = VAULT.name
PROJECTS_ROOT = Path(os.environ.get("PSYCHE_PROJECTS", Path.home() / ".claude" / "projects"))

LIVE_DIR = VAULT / "Wiki" / "sessions" / "live"
BASE_FILE = VAULT / "Wiki" / "sessions" / "fleet.base"

LIVE_WINDOW = timedelta(minutes=3)     # transcript touched this recently => live
RECENT_WINDOW = timedelta(hours=24)    # gets a note written this run
PRUNE_AFTER = timedelta(days=7)        # note removed once this stale

HEAD_BYTES = 256 * 1024
TAIL_BYTES = 512 * 1024

TITLE_MAX = 120

DONE_STATES = {"done", "failed", "stopped", "completed", "cancelled", "canceled", "error"}

# --------------------------------------------------------------------------
# time
# --------------------------------------------------------------------------


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def parse_ts(value) -> datetime | None:
    """Transcript timestamps are ISO-8601 UTC; agent startedAt is epoch millis."""
    if isinstance(value, (int, float)) and value > 0:
        return datetime.fromtimestamp(value / 1000.0, timezone.utc)
    if isinstance(value, str) and len(value) >= 10:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def local_iso(dt: datetime | None) -> str:
    """Local wall-clock, seconds, no offset — what Obsidian shows a human, and
    what sorts correctly as a plain string in a Base."""
    if dt is None:
        return ""
    return dt.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")


# --------------------------------------------------------------------------
# transcripts
# --------------------------------------------------------------------------


def read_head(path: Path, limit: int = HEAD_BYTES) -> list[str]:
    with path.open("rb") as fh:
        blob = fh.read(limit)
    lines = blob.decode("utf-8", "replace").splitlines()
    return lines[:-1] if len(lines) > 1 and len(blob) == limit else lines


def read_tail(path: Path, limit: int = TAIL_BYTES) -> list[str]:
    size = path.stat().st_size
    with path.open("rb") as fh:
        if size > limit:
            fh.seek(size - limit)
        blob = fh.read()
    lines = blob.decode("utf-8", "replace").splitlines()
    return lines[1:] if size > limit and lines else lines


def _loads(line: str) -> dict | None:
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        obj = json.loads(line)
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None


def one_line(text: str, limit: int) -> str:
    text = re.sub(r"\s+", " ", str(text)).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def scan_transcript(path: Path) -> dict:
    """Everything one session note needs, from two slices of a possibly huge file."""
    out: dict = {
        "title": "", "started": None, "last_activity": None,
        "cwd": "", "branch": "", "version": "",
    }

    for line in read_head(path):
        event = _loads(line)
        if not event:
            continue
        if out["started"] is None:
            out["started"] = parse_ts(event.get("timestamp"))
        if not out["title"] and event.get("type") == "ai-title":
            out["title"] = one_line(event.get("aiTitle") or "", TITLE_MAX)
        if out["started"] and out["title"]:
            break

    # The tail wins for everything mutable: ai-title is rewritten as the
    # session evolves, so the LAST occurrence is the truth.
    for line in reversed(read_tail(path)):
        event = _loads(line)
        if not event:
            continue
        kind = event.get("type")
        if out["last_activity"] is None:
            out["last_activity"] = parse_ts(event.get("timestamp"))
        if kind == "ai-title":
            title = one_line(event.get("aiTitle") or "", TITLE_MAX)
            if title:
                out["title"] = title
        if not out["cwd"] and event.get("cwd"):
            out["cwd"] = str(event["cwd"]).replace("\\", "/")
        if not out["branch"] and event.get("gitBranch"):
            out["branch"] = str(event["gitBranch"])
        if not out["version"] and event.get("version"):
            out["version"] = str(event["version"])

    mtime = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
    if out["last_activity"] is None or out["last_activity"] < mtime - timedelta(minutes=5):
        # A tail slice can land past the last timestamped record; mtime is the
        # backstop and is never older than the file's real last write.
        out["last_activity"] = mtime
    if out["started"] is None:
        out["started"] = datetime.fromtimestamp(path.stat().st_ctime, timezone.utc)
    return out


UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def walk_transcripts(cutoff: datetime) -> tuple[list[tuple[Path, datetime]], dict[str, datetime]]:
    """One pass over the transcript tree, split two ways.

    Session-level `.jsonl` files get notes. Subagent journals never do — a
    subagent is a turn inside a session, not a session, and giving each one a
    row would make one working session look like a dozen. Their mtimes are not
    discarded though: a session whose subagent wrote four seconds ago is
    *live*, even if its own transcript has not been flushed since the last
    turn boundary. Dropping that signal is what would make an actively working
    session read as idle. The owning session id is the UUID directory the
    journal sits under.
    """
    sessions: list[tuple[Path, datetime]] = []
    sidechain: dict[str, datetime] = {}
    if not PROJECTS_ROOT.is_dir():
        return sessions, sidechain

    for path in PROJECTS_ROOT.rglob("*.jsonl"):
        try:
            mtime = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        except OSError:
            continue
        if mtime < cutoff:
            continue
        if "subagent" in path.as_posix().lower():
            for part in path.parts:
                if UUID_RE.match(part):
                    if mtime > sidechain.get(part, cutoff):
                        sidechain[part] = mtime
                    break
        else:
            sessions.append((path, mtime))
    return sessions, sidechain


# --------------------------------------------------------------------------
# the claude agents supervisor
# --------------------------------------------------------------------------


def agents_snapshot() -> dict[str, dict]:
    """`claude agents --json --all`, keyed by sessionId. Optional by contract:
    every failure mode collapses to {} and the board is built from transcripts."""
    exe = shutil.which("claude")
    if not exe:
        return {}
    try:
        proc = subprocess.run(
            [exe, "agents", "--json", "--all"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=45, check=False,
            # This runs under pythonw from the every-minute scheduled task. The
            # claude CLI is a .cmd shim; without this flag the child allocates a
            # brand-new visible console, a window that flashes up every minute.
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return {}
    if proc.returncode != 0 or not proc.stdout:
        return {}
    start = proc.stdout.find("[")
    if start < 0:
        return {}
    try:
        records = json.loads(proc.stdout[start:])
    except ValueError:
        return {}
    if not isinstance(records, list):
        return {}

    snapshot: dict[str, dict] = {}
    for record in records:
        if isinstance(record, dict) and record.get("sessionId"):
            snapshot[str(record["sessionId"])] = record
    return snapshot


def slug_for(cwd: str) -> str:
    """Claude Code's own project-directory encoding: every non-alphanumeric
    character becomes a dash. `C:\\dev\\my-app` -> `C--dev-my-app`."""
    return re.sub(r"[^A-Za-z0-9]", "-", cwd or "unknown")


# --------------------------------------------------------------------------
# session model
# --------------------------------------------------------------------------


def classify(last_activity: datetime, agent: dict | None, now: datetime) -> str:
    if now - last_activity <= LIVE_WINDOW:
        return "live"
    if agent:
        state = str(agent.get("state") or agent.get("status") or "").lower()
        if state in DONE_STATES:
            return "done"
    return "idle"


def collect(now: datetime) -> list[dict]:
    agents = agents_snapshot()
    found, sidechain = walk_transcripts(now - RECENT_WINDOW)
    seen: dict[str, dict] = {}

    for path, _mtime in found:
        sid = path.stem
        scanned = scan_transcript(path)
        agent = agents.get(sid) or {}
        cwd = scanned["cwd"] or str(agent.get("cwd") or "").replace("\\", "/")
        title = scanned["title"] or one_line(agent.get("name") or "", TITLE_MAX)
        last_activity = max(scanned["last_activity"], sidechain.get(sid, scanned["last_activity"]))
        seen[sid] = {
            "id": sid,
            "project": path.parent.name,
            "title": title or "(untitled session)",
            "status": classify(last_activity, agent, now),
            "started": scanned["started"],
            "last_activity": last_activity,
            "session_kind": agent.get("kind") or "interactive",
            "cwd": cwd,
            "branch": scanned["branch"],
            "version": scanned["version"],
            "transcript": path.as_posix(),
        }

    # Agents the supervisor knows about whose transcript is missing or has aged
    # out of the scan: still real sessions, so still worth a row.
    for sid, agent in agents.items():
        if sid in seen:
            continue
        started = parse_ts(agent.get("startedAt"))
        if started is None or now - started > RECENT_WINDOW:
            continue
        seen[sid] = {
            "id": sid,
            "project": slug_for(str(agent.get("cwd", ""))),
            "title": one_line(agent.get("name", ""), TITLE_MAX) or "(untitled session)",
            "status": classify(started, agent, now),
            "started": started,
            "last_activity": started,
            "session_kind": agent.get("kind", "background"),
            "cwd": str(agent.get("cwd", "")).replace("\\", "/"),
            "branch": "",
            "version": "",
            "transcript": "",
        }

    return sorted(seen.values(), key=lambda s: s["last_activity"], reverse=True)


# --------------------------------------------------------------------------
# rendering
# --------------------------------------------------------------------------


def yaml_str(value: str) -> str:
    """Double-quoted scalar with JSON escaping — a valid YAML double-quoted
    string for every input, and trivially parseable by the server's reader."""
    return json.dumps(str(value), ensure_ascii=False)


def obsidian_uri(vault_relative: str) -> str:
    return (f"obsidian://open?vault={quote(VAULT_NAME, safe='')}"
            f"&file={quote(vault_relative, safe='')}")


def render_note(session: dict) -> str:
    rel = f"Wiki/sessions/live/{session['id']}"
    facts = [f"`{session['session_kind']}` session in `{session['cwd'] or '(unknown cwd)'}`"]
    if session["branch"]:
        facts.append(f"branch `{session['branch']}`")
    if session["version"]:
        facts.append(f"cli `{session['version']}`")

    lines = [
        "---",
        f"title: {yaml_str(session['title'])}",
        f"project: {yaml_str(session['project'])}",
        f"status: {session['status']}",
        f"started: {local_iso(session['started'])}",
        f"last_activity: {local_iso(session['last_activity'])}",
        "kind: session-record",
        "provenance: assisted",
        "verified: false",
        f"session_id: {yaml_str(session['id'])}",
        f"session_kind: {yaml_str(session['session_kind'])}",
        f"cwd: {yaml_str(session['cwd'])}",
        "---",
        "",
        f"# {session['title']}",
        "",
        f"> {' · '.join(facts)}",
        "> Machine state, written by Psyche's `bridge/bridge.py` every minute.",
        "> Nothing here is knowledge — the transcript is the source and it expires.",
        "",
        "## Last activity",
        "",
        f"`{local_iso(session['last_activity'])}` — content not recorded; "
        "the transcript is the source.",
        "",
        "## Where it lives",
        "",
        f"- Transcript — `{session['transcript'] or '(none on disk)'}`",
        f"- Note — [{session['id']}]({obsidian_uri(rel)})",
        "",
        "See [[fleet.base|the fleet board]] for every session at once.",
        "",
    ]
    return "\n".join(lines)


BASE_YAML = """# Psyche fleet board — every live-session note the bridge writes.
# Machine-managed by Psyche's bridge/bridge.py; edits here are overwritten.
filters:
  and:
    - 'file.inFolder("Wiki/sessions/live")'
    - 'kind == "session-record"'

properties:
  title:
    displayName: Session
  project:
    displayName: Project
  status:
    displayName: State
  last_activity:
    displayName: "Last activity"

views:
  - type: table
    name: Fleet
    order:
      - title
      - project
      - status
      - last_activity
    sort:
      - property: last_activity
        direction: DESC
"""


# --------------------------------------------------------------------------
# writing
# --------------------------------------------------------------------------


def write_if_changed(path: Path, text: str, dry_run: bool) -> bool:
    """The whole no-churn contract lives here: identical bytes, no write, so
    no mtime bump, so no line in tonight's autocommit."""
    data = text.encode("utf-8")
    if path.exists():
        try:
            if path.read_bytes() == data:
                return False
        except OSError:
            pass
    if not dry_run:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return True


FRONT_LAST_ACTIVITY = re.compile(r"^last_activity:\s*(\S+)", re.M)


def prune(now: datetime, keep: set[str], dry_run: bool) -> list[str]:
    """Drop notes whose session has been quiet for PRUNE_AFTER. A note written
    this run is never pruned, whatever its frontmatter says."""
    removed: list[str] = []
    if not LIVE_DIR.is_dir():
        return removed
    for path in sorted(LIVE_DIR.glob("*.md")):
        if path.stem in keep:
            continue
        stamp = None
        try:
            match = FRONT_LAST_ACTIVITY.search(path.read_text(encoding="utf-8")[:1500])
            if match:
                stamp = datetime.fromisoformat(match.group(1)).astimezone(timezone.utc)
        except (OSError, ValueError):
            stamp = None
        if stamp is None:
            stamp = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        if now - stamp > PRUNE_AFTER:
            removed.append(path.name)
            if not dry_run:
                path.unlink()
    return removed


LOG_CAP = 512 * 1024


def append_log(path: Path, line: str) -> None:
    """A minute-poller's log is a diagnostic, not a record — it self-caps rather
    than growing forever behind a task nobody is watching."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.stat().st_size > LOG_CAP:
            tail = path.read_text(encoding="utf-8", errors="replace")[-LOG_CAP // 2:]
            path.write_text(tail[tail.find("\n") + 1:], encoding="utf-8")
        with path.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass  # a log that cannot be written must never take the poller down


# --------------------------------------------------------------------------


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="report, write nothing")
    parser.add_argument("--json", action="store_true", help="dump the session table as JSON")
    parser.add_argument("--quiet", action="store_true", help="print only on change")
    parser.add_argument("--log", metavar="FILE",
                        help="append the summary line here (the scheduled task has no console)")
    args = parser.parse_args(argv[1:])

    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass

    if not VAULT.is_dir():
        print(f"psyche-bridge: vault not found at {VAULT}", file=sys.stderr)
        return 1

    now = now_utc()
    sessions = collect(now)

    if args.json:
        print(json.dumps(
            [{**s, "started": local_iso(s["started"]),
              "last_activity": local_iso(s["last_activity"])} for s in sessions],
            indent=2, ensure_ascii=False))
        return 0

    if not args.dry_run:
        LIVE_DIR.mkdir(parents=True, exist_ok=True)

    written = [s["id"] for s in sessions
               if write_if_changed(LIVE_DIR / f"{s['id']}.md", render_note(s), args.dry_run)]
    base_changed = write_if_changed(BASE_FILE, BASE_YAML, args.dry_run)
    removed = prune(now, {s["id"] for s in sessions}, args.dry_run)

    live = sum(1 for s in sessions if s["status"] == "live")
    changed = bool(written or removed or base_changed)
    stamp = now.astimezone().strftime("%Y-%m-%d %H:%M:%S")
    summary = (f"{stamp} psyche-bridge: {len(sessions)} session(s), {live} live, "
               f"{len(written)} note(s) written, {len(removed)} pruned"
               f"{', fleet.base updated' if base_changed else ''}"
               f"{'  [dry-run]' if args.dry_run else ''}")

    if not args.quiet or changed:
        print(summary)
    if args.log and (not args.quiet or changed) and not args.dry_run:
        append_log(Path(args.log), summary)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
