# The organs: scripts behind living-research

Every script here is deterministic and spends zero model tokens. Together they are the
mechanical half of distillation, the receipt lint, the regression check, and the nightly
housekeeping. The Vault Recall Kit (`../../vault-recall/`) provides the index and the hook;
these sit beside them.

These were lifted from a working vault and generalised on a vault path. Treat them as working
sketches: the docstring at the top of each says exactly what it is for, and if one does not fit
your vault, have your agent rewrite it to the same contract. The shape matters more than the code.

## Install

1. Copy this folder to `<vault>/99-Meta/scripts/` (keep `vendor/` beside the wrapper).
2. Set `VAULT_PATH` to the vault's absolute path in your environment, or pass `--vault` /
   `-Vault` to each script. Every script falls back to "the vault this file lives in" when run
   from `<vault>/99-Meta/scripts/`.
3. Python 3.10+. No pip installs.

## What each one does

| Script | Job | When it runs |
|---|---|---|
| `harvest_sessions.py` | catalogues agent sessions into `Wiki/sessions/session-index.md`, drops a candidates report in `+Inbox/` | first step of `/distill`; also safe any time |
| `extract_transcript.py` | text-only view of one transcript, tool results dropped, long ones elided | `/distill`, per session in scope |
| `receipts_check.py` | every session id in a note is catalogued, every cited path exists; `archive_transcript()` copies a transcript so its receipt outlives expiry | `/distill`, after each batch |
| `check_wiki_evidence.py` + `vendor/` | the receipt lint: Raw links resolve with exact casing, quoted literals appear verbatim in the cited raws, orphan raws listed | after each distill batch; before trusting a Wiki note |
| `slate_check.py` + `slate_prompts.jsonl` | the regression check: real prompts must surface their expected sources in the slate's top five | when the index, the hook or a corpus changes; end of `/distill`. Never nightly |
| `autocommit.ps1` / `.sh` | nightly: rebuild the index, back up new transcripts incrementally, commit if dirty | scheduled task or cron, once a day |
| `mirror_folders.ps1` + `mirror_folders.txt` | copy prose from approved research folders into `Raw/research/`, never overwriting | nightly after autocommit, or from `/distill` |
| `extract_conversations.py` | a claude.ai export zip into `Raw/claude-export/`, one markdown per conversation | once, at vault founding, and after each new export |
| `extract_export.py` | `memories.json` and design artifacts from the same zip | same |

## Environment variables

| Variable | Default | Used by |
|---|---|---|
| `VAULT_PATH` | the vault the script lives in | all |
| `VAULT_INDEX_SCRIPT` | `<vault>/.vault-recall/vault_index.py` | `slate_check.py`, `autocommit.sh` |
| `CLAUDE_PROJECTS` | `~/.claude/projects` | `receipts_check.py`, `autocommit.sh` |
| `TRANSCRIPT_ARCHIVE` | `~/.claude/transcript-archive` | `receipts_check.py` (archive of distilled transcripts) |
| `TRANSCRIPT_BACKUP` | `~/.claude/transcript-backup/projects` | `autocommit.sh` (nightly incremental copy of everything) |
| `WIKI_CHECKER` | `vendor/check_evidence.py` | `check_wiki_evidence.py` |

Two different folders on purpose: the nightly backup is a safety copy of every transcript;
the archive holds the ones a note cites, forever, by session id.

## Scheduling

Windows, once, from PowerShell (adjust the paths):

```
schtasks /Create /TN Vault-Nightly /SC DAILY /ST 03:30 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\path\to\vault\99-Meta\scripts\autocommit.ps1 -Vault C:\path\to\vault"
```

Then open Task Scheduler, find Vault-Nightly, and in Conditions untick "Start the task only
if the computer is on AC power" and in Settings tick "Run task as soon as possible after a
scheduled start is missed". Without the first, a laptop on battery at 03:30 silently skips the
run; without the second, a sleeping laptop never catches up.

macOS and Linux:

```
crontab -e
30 3 * * * VAULT_PATH=/path/to/vault /path/to/vault/99-Meta/scripts/autocommit.sh
```

Hooks and scheduled tasks run without your shell's PATH tweaks. Use absolute interpreter
paths if `python` is not on the system PATH.

## What is deliberately not here

No scheduled model call of any kind. No daemon. No vector store. The model-spending half of
distillation is the `distill` skill, run by hand.
