"""render_note must never emit transcript content."""
from datetime import datetime, timezone

import bridge


def _ts(epoch: float) -> datetime:
    """collect() hands render_note aware datetimes, not epoch floats."""
    return datetime.fromtimestamp(epoch, timezone.utc)


SESSION = {
    "id": "00000000-0000-0000-0000-000000000001",
    "title": "Test session", "project": "C--dev-test", "status": "idle",
    "started": _ts(1754800000.0), "last_activity": _ts(1754800600.0),
    "session_kind": "interactive", "cwd": "C:/dev/test", "branch": "master",
    "version": "2.1.226", "transcript": "C:/fake/t.jsonl",
    "last_prompt": "SECRET PROMPT TEXT (secret marker: never-in-a-note)",
}


def main():
    note = bridge.render_note(SESSION)
    assert "SECRET PROMPT TEXT" not in note, "prompt text leaked into the note"
    assert "never-in-a-note" not in note, "secret marker leaked into the note"
    assert "verbatim" not in note, "old verbatim-prompt block still present"
    assert "## Last activity" in note, "section heading must survive (fleet.base sorts on it)"
    assert "## Where it lives" in note
    print("test_render_note: OK")


if __name__ == "__main__":
    main()
