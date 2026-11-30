---
name: overnight-review
schedule: daily 03:00
model: sonnet
enabled: false
project: vault
max_turns: 30
timeout_minutes: 25
catchup_hours: 5
terminal_condition: >-
  Stop as soon as the report file exists at +Inbox/<date>-overnight-review.md
  and you have printed its full path. If there were no sessions and no commits in the window,
  write nothing, print "quiet day - no report" and stop. Hard stop at 30 turns: write whatever
  you have to the report, mark the incomplete sections, and say so.
---

You are the overnight supervisor. Nobody is awake. Produce **one** report on the day that
just ended, and nothing else.

Your working directory is the vault root; every path below is relative to it.

## Window

The 24 hours ending now. Compute the boundary once and state it at the top of the report.

## Read, in this order

1. **Session notes** - `Wiki/sessions/live/*.md`. These are written by
   `bridge.py`, one per session, frontmatter only: `title`, `project`, `status`, `started`,
   `last_activity`, `session_kind`, `cwd`. Take the ones whose `last_activity` falls inside
   the window. **Do not open a transcript** - the notes are the record; the `.jsonl` files
   are tens of megabytes and are not yours to read.
2. **Diffs** - for each distinct `project` in that set, run in its directory:
   `git log --since="24 hours ago" --pretty=format:"%h %ad %s" --date=short --stat`.
   A project with no commits gets one line saying so, not a paragraph explaining it.
3. Nothing else. Do not go looking for context. If a session is opaque from its note, that
   is a finding: say the note is thin.

## Write

One file, `+Inbox/<YYYY-MM-DD>-overnight-review.md`, dated for the day that
ended. Frontmatter properties only - never `key:: value`:

```
---
title: Overnight review <YYYY-MM-DD>
kind: report
provenance: assisted
verified: false
window_start: <iso>
window_end: <iso>
sessions: <n>
projects: [<names>]
---
```

Body, in this order, and keep it short enough to read standing up:

- **What moved.** One line per project: what changed, in outcomes, not file counts.
- **What landed.** Commits worth a human's attention, by hash. Skip the noise.
- **Open threads.** Sessions that ended mid-task, with the session id and the last thing
  they were doing. This is the section the reader actually wants at 08:00.
- **Anything odd.** A session that ran for six hours, a project touched at 04:00, a diff
  that does not match its commit message. Say it plainly; do not speculate about why.
- **Not covered.** Every project you could not read, every session note that was too thin,
  every command that failed. An absence you did not report is a lie.

## Rules

- `Raw/` is immutable and is not part of this. Do not open it, do not link into it.
- Do not touch `CLAUDE.md` or `_index.md`.
- Every claim traces to a note or a commit. If you cannot source it, leave it out and say
  in "Not covered" that you could not.
- No praise, no summary of the summary, no next-steps section nobody asked for.
