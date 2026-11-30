---
name: distill
description: Use when the owner types /distill or asks to distill what accumulated since the last run into the vault, when harvest reports or research digests are piling up in the inbox, when new PDFs or research folders have not been indexed, or when agent transcripts are about to expire before anything was learned from them. Not for a single note or a single paper; that is an ordinary session's job.
---

# /distill

The one routine where a model spends tokens on the vault. It turns everything that
accumulated since the last run into notes with receipts, then stops. It runs when the owner
decides, never on a schedule, and never without printing an estimate and waiting for a go.

**REQUIRED BACKGROUND:** the `living-research` skill, `references/distillation.md`. This file is
the procedure; that file is the why and the shapes.

## Preconditions

- The vault has the Vault Recall Kit layer (index, hook, recall skill) and the scripts from
  `living-research/scripts/` in `<vault>/99-Meta/scripts/`, tests passing.
- `VAULT_PATH` is set, or the session runs from the vault.
- A marker file `<vault>/99-Meta/logs/distill.marker` holds the last run's timestamp. Absent
  means first run: everything is in scope.

## The run, in order

### 1. Scope (zero tokens)

List what is newer than the marker, by class, with counts:

- **sessions:** transcripts under the harness's folder (`~/.claude/projects/**/*.jsonl`, main
  sessions only, skip anything with `subagent` in the path) whose id is not already a
  `Wiki/sessions/*.md` note;
- **papers:** PDFs in the approved folders whose sha256 has no `Raw/papers-text/<slug>/` yet;
- **mirrors:** new prose files under the approved research folders;
- **drops:** `+Inbox/*.md` with `kind: idea`, `kind: harvest-report`, or research digests from
  other agents, newer than the marker.

Print the four counts. If all are zero, say so and stop.

### 2. Zero-token steps, in this order

```
python 99-Meta/scripts/harvest_sessions.py                     # catalogue, candidates report
powershell -File 99-Meta/scripts/mirror_folders.ps1            # or the .sh; approved folders only
<papers pipeline> select / extract / export                     # only if the GPU is idle (see below)
python 99-Meta/scripts/extract_transcript.py <id>.jsonl > <views>/<id>.md   # per session in scope
<scaffold> per session: frontmatter with touched, subsystems, commits, turns, duration
python .vault-recall/vault_index.py build
```

`<papers pipeline>` and `<scaffold>` are yours to supply: the kit ships no PDF pipeline and no
session-note scaffolder, and every other step runs without them.

The scaffold is the deterministic header of the session note (shape in
`living-research/references/distillation.md` §5). If the papers pipeline uses the GPU, check
for the machine's real workload by process name first (a build, a render, a timing run) and
skip extraction with one line in the run note if it is busy.

### 3. Estimate, then WAIT

Print one table and stop for the owner's go. No worker runs before the go.

| class | items | input tokens (chars / 4) | output tokens (est.) | model |
|---|---|---|---|---|
| session notes | n | sum of view sizes | items x 2,000 | mid-tier, high effort |
| flagged sessions (extra learning notes) | n | included above | items x 1,500 | same |
| paper cards (only if the owner turned cards on) | n | page text sizes | items x 400 | same |
| **total** | | | | |

On a subscription the total is what this run draws from the weekly limit, so it is printed
even though there is no dollar figure. Offer `--max-items N` for a first taste.

### 4. Workers

- **One worker per item. One file per worker, at its own path.** No shared state.
- **Model:** the current mid-tier model at high effort for every class (Sonnet-class). Never the
  largest model for workers; never the smallest for session notes, whose summaries were too
  thin to query. The orchestrating session is also mid-tier.
- **Concurrency:** eight; two if the machine's real workload is running. Use the harness's
  workflow or fan-out tool if it has one; otherwise dispatch sub-agents in batches of eight.
- **Batches of ten, lint after each batch:**
  ```
  python 99-Meta/scripts/receipts_check.py <note>
  python 99-Meta/scripts/check_wiki_evidence.py <vault> <note>
  ```
  A failing note goes back to its worker once with the lint output appended. A second failure
  parks it: move it to `+Inbox/distill-parked-<id>.md` with the reason at the top. If more than
  a third of a batch parks, stop the run and report.

#### The session-note worker prompt (send verbatim, filling the brackets)

```
Write ONE note at [absolute output path]. Do not write anything else anywhere.

Input: the transcript view at [view path] and the scaffold at [scaffold path]. The scaffold's
frontmatter is final: copy it unchanged to the top of the note.

Shape, with these headings in this order:
## Asked         what the owner wanted, two to four lines, in the session's own words
## Built         what landed: files, passes, scripts, each with the commit it sits in (from the scaffold)
## Decided, and why   one paragraph per decision: the reason, not just the outcome
## Broke, and how it was fixed
## Measured      numbers with their gate or script name
## Open          what was left, and what the session said should happen next
## Receipts      five to ten lines: - `[session id]` "<verbatim quote from the view>"

Rules: 60 to 100 lines. Every quote in Receipts must appear character for character in the
view; a paraphrase is not a receipt. Exact file, symbol and subsystem names in backticks.
Write nothing you cannot point at in the view. If the view is cut, say which part is missing
under Open. Return only the path you wrote.
```

#### The learning-note worker (flagged sessions only)

Same input, plus: "If this session produced a lesson that applies beyond itself, write ONE
additional note at `Wiki/<domain>/<slug>.md` with `provenance: distilled`, a `> Raw:` or
session-id receipt per claim, and a title that states the lesson as a claim. If it did not,
write nothing extra and say so."

#### The paper-card worker (only when cards are on)

Input: the page files of one paper or chapter. Output: one card in the shape of
`living-research/references/papers.md` §5, with the page map citing page files by path.

### 5. Landing

| output | lands in |
|---|---|
| session notes | `Wiki/sessions/` |
| learning notes | `Wiki/<domain>/` |
| paper cards | `Raw/papers/` |
| proposals to a charter (`kind: proposal`, with anchor, line and receipt) | `+Inbox/` |
| anything that failed lint twice | `+Inbox/distill-parked-*.md` |

Never `Ethos/`. Never `Raw/` outside the pipeline folders. Never a founding document.

### 6. End of run

```
python .vault-recall/vault_index.py build
python 99-Meta/scripts/slate_check.py            # print hits/total beside the last run's
```

Write `+Inbox/<date>-distill.md`: what landed by class, what was parked and why, proposals
written, ideas left open, the slate hit rate, the token total actually spent. For every session
distilled, `receipts_check.archive_transcript(id)` so its receipt outlives expiry. Delete the
harvest reports that this run consumed. Move the marker. Say one line to the owner: counts,
parked, the run note's path.

## Guardrails

- Never run without the estimate step and the owner's go.
- Never start a GPU extractor while the machine's real workload runs.
- Never edit the charters, raw sources outside the pipeline folders, or the founding documents.
- Never the largest model for workers. Never schedule this skill.
- Never write a note whose quotes you cannot find verbatim in the view.
- A run that is interrupted leaves nothing half-written: each worker writes one file at the end
  of its work, and the marker moves only at the end of the run.

## Red flags, stop and re-read this file

- "The estimate is obviously small, I'll skip the wait."
- "I'll summarise these three sessions in one note to save tokens."
- "The quote is close enough."
- "I'll fix the charter directly, it's one line."
- "Let me schedule this nightly so it's never behind."
