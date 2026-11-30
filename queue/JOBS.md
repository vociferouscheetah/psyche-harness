# JOBS.md — the job-file spec

Nocturne is the scheduled side of Psyche. **A job is one markdown file.** It is declarative,
version-controlled, and readable by a human at 3am with no tooling. `runner.ps1` reads
`queue/jobs/*.md`, decides which are due, and executes each one as a single
`claude -p` call. Nothing else in this repo schedules anything.

> **The queue is DISARMED.** `runner.ps1` refuses to execute anything until `dcg`
> (the destructive-command guard) resolves on PATH. Dry-run always works. There is no
> override switch, deliberately. See `ARM.md`.

---

## 1. Anatomy

```markdown
---
name: overnight-review
schedule: daily 03:00
model: sonnet
terminal_condition: >-
  Stop when the report file exists in +Inbox and you have printed its path.
  Hard stop at 30 turns even if incomplete — write what you have and say so.
project: vault
max_turns: 30
timeout_minutes: 25
enabled: true
---

Everything below the closing fence is the prompt body, verbatim.

Write it as instructions to an agent that has no memory of this conversation,
because it doesn't.
```

Frontmatter is a **closed shape**, not YAML. The parser handles exactly:

| Form | Example |
|---|---|
| scalar | `model: opus` |
| quoted scalar | `name: "overnight review"` |
| folded block | `terminal_condition: >-` then indented lines, joined with spaces |
| literal block | `notes: \|` then indented lines, newlines kept |
| list | `always_load:` then `  - mcp__x__y` lines |

An unquoted value is truncated at ` #` — inline comments work, but quote any value that
contains a hash. Anything the parser does not recognise is left as a raw string; nothing
is silently coerced.

---

## 2. Fields

### Required — a job missing any of these is REFUSED, never executed

| Field | Meaning |
|---|---|
| `name` | Unique. Names the receipt and the run output. `[A-Za-z0-9._-]` only. |
| `schedule` | See §3. `manual` is a valid schedule — it simply never comes due. |
| `model` | `haiku` \| `sonnet` \| `opus` \| a full model id. Passed to `--model` verbatim. |
| `terminal_condition` | **The rule this queue exists for.** See §4. |
| *(body)* | A non-empty prompt below the closing fence. |

### Optional

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` parks a job without deleting it. Parked ≠ refused. |
| `project` | — | A project name from `psyche.config.json`; resolves to its path as the cwd. |
| `cwd` | repo root | An explicit working directory. Wins over `project`. |
| `max_turns` | `30` | `--max-turns`. A turn ceiling is a terminal condition the model cannot argue with. |
| `timeout_minutes` | `30` | Wall-clock kill. The runner kills the process and records `timeout`. |
| `catchup_hours` | `6` | How stale an occurrence may be and still fire. A 03:00 job does not run at 14:00. |
| `permission_mode` | `default` | `--permission-mode`. `bypassPermissions` is only defensible behind `dcg`. |
| `allowed_tools` | — | List → `--allowedTools`. Narrow the blast radius before you widen the model. |
| `append_system_prompt` | — | → `--append-system-prompt`. |
| `mcp_config` | — | Path to an MCP config file → `--mcp-config`. See §6. |
| `always_load` | — | List of tool names to force-load. See §6. |
| `tags` | — | Free-text list, for your own sorting. The runner ignores them. |

---

## 3. Schedules

Five forms. Nothing cron-shaped, because a cron expression at 3am is a puzzle.

```
manual                 never due. Runs only via:  runner.ps1 -Job <name> -Force
hourly :20             every hour at twenty past
daily 03:00            every day
weekdays 07:30         Mon–Fri
weekly Sun 04:00       one day a week
```

Times are **local, 24-hour**. The runner computes the *most recent occurrence at or before
now*; a job is due when that occurrence has no receipt and is younger than `catchup_hours`.
That is what makes the queue safe to poll every 15 minutes: firing is idempotent per
occurrence, and a machine that was asleep at 03:00 catches up at 06:00 but not at 20:00.

---

## 4. The terminal condition

**A job without one is refused.** Not warned about — refused, at parse time, before any
scheduling decision. An unattended agent with no stopping rule is the failure mode this
whole queue is built around.

It is not decoration: the runner **appends it to the prompt** it sends, under a header the
model cannot miss, together with the turn ceiling. Write it as a stopping *test*, not an
aspiration:

- good — *"Stop when `+Inbox/2026-08-03-review.md` exists and you have printed its path. Hard stop at 30 turns; write what you have."*
- bad — *"Do a thorough job and finish up."*

Two ceilings back it: `max_turns` (the CLI enforces it) and `timeout_minutes` (the runner
enforces it). The prose condition is what makes the agent stop *early and cleanly*; the
ceilings are what stop it at all.

---

## 5. What a run leaves behind

```
queue/runs/2026-08-03/
  overnight-review.20260803-0300.json      receipt — argv, exit code, cost, session id
  overnight-review.20260803-0300.out.md    the agent's final message
  overnight-review.20260803-0300.raw.json  claude --output-format json, verbatim
  overnight-review.20260803-0300.err.txt   stderr (only if non-empty)
  runner.log                               one line per decision, appended
```

The **receipt is the record of the occurrence** — its presence is what stops a job firing
twice. Delete a receipt and that occurrence becomes due again; that is the intended way to
re-run a night.

Nothing here is knowledge. **Knowledge goes in the vault**, written by the agent itself
because its prompt told it to. The runner never writes to the vault —
`queue/runs/` is a log, and a log you can delete.

---

## 6. MCP jobs — the rule, documented before anyone needs it

No job in this repo uses MCP today and no MCP server is configured. When one does:

1. Point the job at a config file: `mcp_config: <repo>/queue/mcp/<name>.json`.
2. **Set `always_load` to the exact tools the job needs.** The runner sets
   `ENABLE_TOOL_SEARCH=1` for any job with an MCP config, so tool *schemas* are deferred
   and must be fetched before use. A named tool in `always_load` is passed through to the
   session as an eager load — its schema is present in the first turn.
3. A tool that is neither in `always_load` nor searched for **cannot be called.** An
   unattended job that discovers this at turn 12 has already burned the night.

The trade is deliberate: deferring schemas keeps a job's context small enough that the
prompt still fits beside a large MCP surface; `always_load` buys back determinism for the
two or three tools the job actually turns on.

---

## 7. Running it by hand

```powershell
# what would fire right now — executes nothing, ever
powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -DryRun

# machine-readable, for the app and the gate
powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -DryRun -Json

# pretend it is 03:05 last Tuesday
powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -DryRun -Now "2026-08-03T03:05:00"

# one job, ignoring the schedule (still refuses while disarmed)
powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -Job overnight-review -Force
```

Exit codes: `0` nothing to do or all runs succeeded · `2` a job ran and failed ·
`3` **disarmed** — `dcg` is not installed and nothing was executed · `1` a usage error.

---

## 8. Presets

`queue/presets/` holds three supervisor templates. They are **not scheduled** — a preset
is not in `jobs/`, so the runner never sees it. Copy one into `queue/jobs/`, edit the
frontmatter, and it becomes a job.

Each ships `enabled: false`. Copying one therefore gives you a *parked* job: it is parsed,
listed, and refused nothing — and it still does not fire until you turn it on by hand. Read
the prompt body before you do; a preset is a starting point, not a configuration.

| Preset | Model | What it is |
|---|---|---|
| `overnight-review.md` | sonnet | the day's session notes + diffs → one vault `+Inbox` report |
| `doctrine-distill.md` | opus | flagged sessions → Doctrine drafts, marked `verified: false` |
| `research-fanout.md` | sonnet | N parallel web agents on one question → one synthesised report |
