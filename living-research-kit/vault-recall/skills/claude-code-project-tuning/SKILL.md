---
name: claude-code-project-tuning
description: Audit a Claude Code installation against its own session history to find the mistakes it actually repeats, decide whether each rule should be universal or project-local, and convert the chronic ones into deterministic guards. Mines session JSONL for user corrections, self-admissions, failed tool calls and stuck loops; cross-checks every finding against the rule that was supposed to prevent it; then ablates the rule surface using Boris Cherny's delete-and-measure method with a canary set as the safety net. Use when CLAUDE.md has grown large, when the same correction keeps recurring, before or after a model upgrade, or when someone asks "is my context helping or hurting?"
---

# Claude Code Project Tuning

Your rule file is a record of what went wrong. That does not make it the fix.

This skill audits a real installation against its own history and answers three questions
with receipts:

1. **What does this setup actually get wrong, repeatedly?**
2. **Which of those already had a rule — and why did the rule not hold?**
3. **What should be deleted, what should be promoted, and what should become a hook?**

The governing finding, which this skill exists to operationalise: **prose rules do not fire
at the moment of action.** In the audit that produced this skill, a failure mode with 17
occurrences over 30 days went to zero the day a PreToolUse hook was installed — after the
same rule had already been written into a memory *and* a full skill, and broken anyway.

The second finding, which is the reason Step 5 exists: that hook closed 17 of the **111**
failed calls in its family. The rest were the same habit in a different syntax, and the guard
did not match them. **Write the guard against the behaviour, not against the syntax you last
saw it in.**

---

## The rule that governs every decision here

> **Boris Cherny** (@boris_cherny, 2026-01-05): *"Try deleting your CLAUDE.md every 3 months.
> Then add back an instruction at a time when you see the model struggling with it."*
>
> **Root Access, 2026-07-27:** *"Every six months, delete your CLAUDE.md, delete your skills,
> delete your hooks. See what the model does."* · *"The model is actually a little bit more
> intelligent without these prompts."*

Read the qualifier too, or you will over-apply it: *"When you use Claude Code as a product,
you do actually want some of these prompts."* The method is **ablation**, not deletion.
Delete, measure, add back only what the model demonstrably still needs.

Supporting evidence, if you need to justify the trim to yourself:

- **arXiv 2602.11988** (ETH Zurich, 2026-02): repository context files *"do not generally
  improve task success rates, while increasing inference cost by over 20% on average."*
- **Anthropic docs:** target **under 200 lines** per CLAUDE.md. *"Bloated CLAUDE.md files
  cause Claude to ignore your actual instructions."* *"To block an action regardless of what
  Claude decides, use a PreToolUse hook instead."*
- **arXiv 2607.25398** (`HANDBOOK.md`): frontier models follow long standing-instruction
  documents **under 37%** of the time, and *"the agent's self-report is the least reliable
  artifact in the trajectory."*

---

## Step 1 — Mine the sessions

```bash
python references/scripts/mine_sessions.py OUTDIR
```

Groups every project directory under `~/.claude/projects` and writes, per group:

| File | What it holds |
|---|---|
| `*-corrections.txt` | user turns pushing back on Claude |
| `*-terse.txt` | the short ones — **start here**, they are unmistakably the user's voice |
| `*-admits.txt` | assistant turns admitting error — the most honest record in the corpus |
| `*-errors.txt` | every failed tool call, paired to the call that caused it, classified |
| `*-struggles.txt` | runs of ≥2 consecutive failures on one target — Claude stuck in a loop |
| `SUMMARY.md` | counts per group and per failure class |

To group several directories into one project, or to scope the run:

```bash
python references/scripts/mine_sessions.py OUTDIR \
  --group "myapp=C--dev-myapp,C--dev-myapp-build" \
  --group "website=C--dev-website"
```

**Two traps that will corrupt your analysis if you skip them:**

- **Not every "user" turn is the user.** People paste other assistants' output into the
  terminal. Polished multi-paragraph "user" prose is pasted material. Real corrections are
  short, blunt, often lowercase. `*-terse.txt` exists for this reason.
- **A failing test is not a Claude mistake.** A verification gate exiting non-zero because it
  found a real regression is the tool working. Separate those out and say how many you excluded.

**Check retention before you trust a gap.** Claude Code auto-deletes old transcripts. Run
`ls -1t ~/.claude/projects/<dir>/*.jsonl | tail -1` per project. A project with 200 commits
and 4 retained sessions has no transcript evidence — fall back to `git log` and say so.

---

## Step 2 — Read the corpus with agents, not by hand

The corpus is too large for one context and too repetitive to skim. Fan out. One agent per
digest file, plus these four, which produce the findings that matter most:

- **Git forensics** — revert commits, fix-of-a-fix chains, the top churn files. Ask what
  fraction of commits are corrective.
- **Rule-surface audit** — read every CLAUDE.md, rules file and doctrine file in full.
  Catalogue each rule as **universal / contextual / dead / harmful-or-ambiguous**, with counts
  and token weight.
- **Rule-violation matching** — take the findings and the catalogue and find the overlaps: a
  mistake that happened *despite* a written rule. Verify the rule predates the violation
  (`git log -- CLAUDE.md`). This is the highest-value output of the whole audit.
- **Context-harm audit** — hunt for cases where following the written context was *wrong*:
  stale numbers, superseded specs, docs that outran the code. Be honest if you find little.

Then verify adversarially: hand the findings to fresh agents told to **refute** them, and
default to refuted when uncertain. Inflated occurrence counts are the common failure.

---

## Step 3 — Classify every rule that failed

For each rule that existed and was broken anyway, answer two questions.

**Universal or contextual?**

| Universal | Contextual |
|---|---|
| About being a competent engineer | Meaningless outside this repo |
| "Verify what you claimed, not that a command ran" | D3D12 resource-state rules |
| "One measurement is not a noise floor" | Shader/DXIL staleness |
| "Don't build when asked a question" | This repo's test cadence |
| → `~/.claude/CLAUDE.md` or a hook | → project `CLAUDE.md` or `.claude/rules/` |

**Why did it fail?** The taxonomy, in the order you should suspect it:

1. **It was never loaded.** Claude Code loads project memory from the **cwd**, not from the
   paths being edited. Editing `C:\dev\foo` from a session rooted elsewhere runs with `foo`'s
   entire rule surface off. Check this first — it masquerades as disobedience.
2. **It must fire at a moment when nothing is being consulted** — the reach for one fewer tool
   call, the claim that work is done. Prose cannot win here. This is hook territory.
3. **It is buried.** Rule #340 of 587 competes with 586 others.
4. **It is contradicted elsewhere** in the same file or by another doc.
5. **It is wrong or stale.** The rule itself is the bug.

---

## Step 4 — Ablate, with a safety net

**Build the canary set first.** Ablation without a failure signal is guessing. A canary set
is a fixed list of questions with known answers, asked cold in a fresh session, scored
PASS/PARTIAL/FAIL **with the number of file reads recorded**. Rising read counts are an early
warning even when answers stay correct.

Two integrity rules, learned the hard way: **exclude the canary file from any search index**
(it will otherwise be the top hit for its own questions), and score an answer **FAIL** if its
only source was the canary file itself.

Then, in order:

1. Run the canaries. **Record the baseline.**
2. Create `~/.claude/CLAUDE.md` if it does not exist — universal rules only, ≤40 lines.
3. Cut each project `CLAUDE.md` toward ≤200 lines. Run `/doctor`, which auto-proposes trims.
4. **Move knowledge, don't delete it.** Measured facts and hard-won gotchas are *knowledge*,
   not instruction — they belong in a **skill**, which costs only its description until
   invoked. Instructions compete with the model's judgment; knowledge cannot be re-derived.
5. Re-run the canaries. Hold → the trim was free. Drop → add back **one** item, re-run.

**Placement, once you know what each item is:**

| Content | Home | Why |
|---|---|---|
| Must hold every time, no exceptions | **hook** | The only real enforcement |
| Universal behaviour | `~/.claude/CLAUDE.md` | Loaded everywhere |
| Project behaviour | project `CLAUDE.md` | Survives compaction |
| Behaviour for *some files* | `.claude/rules/` + `paths:` | ⚠ does **not** survive compaction |
| Reference knowledge, gotchas, procedures | **skill** | Description-only until used |
| Facts about the user/machine | auto memory | 200 lines / 25 KB budget |

---

## Step 5 — Convert the chronic ones into hooks

A rule broken three or more times despite being written down has proven prose does not work
for it. Exit code **2** from a `PreToolUse` hook blocks the call outright and the model
cannot override it.

Hooks worth having on almost any setup:

- **No heredocs for scripts.** `python - <<'PY'` adds a parsing layer with its own opinions
  about quotes and `$`; the error names the *shell* while the bug is in the *script*. Write
  the script to a file and run the file. **Match every shell tool, not just Bash** — the
  PowerShell path is the one people forget.
- **Non-ASCII guard** on source files. An em-dash in a C++ string literal is
  `error C2001: newline in constant`. The same character in a UTF-8-without-BOM PowerShell
  script silently breaks it under PowerShell 5.1's cp1252 decoding.
- **Repeat-command breaker.** Third identical tool input in a window ⇒ block with "diagnose,
  don't retry." The audit's worst loops were not hard problems — they were the same command
  fired 6 and 12 times, once against an error message that literally read *"Do not retry."*
- **Expensive-command guard.** Long test suites launched unasked, on a machine the user is
  trying to work on.
- **Completion gate** as a `Stop` hook. ⚠ Claude Code overrides a Stop hook after **8
  consecutive blocks** — it is a strong nudge, not an absolute gate.

---

## Step 6 — Session discipline (free, no config)

- **`/clear` after two corrections on the same issue.** Anthropic's own documented rule: the
  context is now cluttered with failed approaches, and a clean session with a better prompt
  beats a long session carrying them.
- **Set `cwd` to the repo you are editing.** See failure mode #1 above.
- Instruction-following decays with **turn count** independently of file size (arXiv 2605.12922),
  so a shorter session helps even with a perfect rule file.

---

## What not to do

- **Do not write more rules.** Added prose degrades adherence to *all* instructions, not just
  the new ones. If a rule is being ignored, the fix is usually deletion or a hook — not emphasis,
  not capital letters. An append-only ledger of past failures grows without reducing failure rate.
- **Do not delete hard-won knowledge.** Move it into a skill. Losing a measured fact costs more
  than carrying it.
- **Do not skip the canaries.** Untested ablation is how you find out in three weeks.
- **Do not trust the agent's own completion report.** It is, measurably, the least reliable
  artifact in the trajectory.

---

## Files

```
references/
  the-workflow.md          a template brief, and how the research was actually run
  scripts/mine_sessions.py the extractor
```
