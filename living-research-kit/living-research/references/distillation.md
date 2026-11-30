# Distillation — the routine

Distillation is the one place a model spends tokens on the vault. It turns what accumulated since
the last run into notes with receipts: agent sessions, PDFs, mirrored research folders, inbox drops.
It is a command the owner runs when it feels due, never a schedule, never a requirement.

## 1. Scope by marker

A marker file holds the timestamp of the last run. Scope is everything newer:

- agent sessions in the harness's transcript folder (main sessions, not sub-agent transcripts) whose
  id is not yet in `Wiki/sessions/`;
- PDFs in the approved folders whose sha256 has no page files yet;
- new files under the mirrored research folders;
- inbox drops of kind `idea` and research digests dropped by other agents.

Skipping a month makes the next run bigger. Nothing is lost in between because the only timed
job is a silent transcript backup (a copy line in the nightly commit script), which exists
precisely so that the owner never has to run distillation on a deadline.

## 2. Zero-token steps, in order

1. **Backup** new transcripts to a dated folder outside the vault.
2. **Catalogue** sessions: one row each (date, project, title, turns, branch) into a session index
   note; flag candidates by turn count or a title pattern. Deterministic.
3. **Mirror** the approved research folders into `Raw/` (prose only; never generated HTML,
   metadata dumps or virtual environments).
4. **Extract** new PDFs to page files (papers.md), only when the GPU is idle if the extractor uses it.
5. **Make views**: reduce each transcript in scope to a text-only view (prompts, assistant text,
   tool names; tool results dropped). This cuts input five to ten times before any model reads it.
6. **Scaffold** each session note's frontmatter from the transcript: files and symbols touched,
   commits, duration, subsystems derived from paths. Deterministic, and it is half of what makes a
   session note queryable later.
7. **Rebuild** the index.

## 3. Estimate, then wait

Print one table: items per class, input characters divided by four as tokens, expected output
tokens, the model, the total. On a subscription the total is what the run draws from the weekly
limit, so it is printed even without a dollar figure. Then wait for the owner's go. A `--max-items`
cap exists for a first taste.

## 4. Workers

- **One worker per item, one file per worker, its own path.** No shared state, so the fan-out
  needs no coordination and a failed worker leaves nothing half-written elsewhere.
- **Model:** one mid-tier model at high effort for everything is the simplest rule and it is
  enough, because the task is grounded summarisation of text the worker is handed, and because the
  lint, not the model, is what guarantees fidelity. The largest model is reserved for the supervising
  session, if anything. Smaller models were tried for session notes and produced summaries too thin
  to query.
- **Orchestrator:** the session that counts, estimates, dispatches and verifies. It runs on the same
  mid-tier model; nothing in that loop needs more.
- **Concurrency:** eight workers, or two when the machine is doing something that matters (a build,
  a render, a timing run). The routine checks for that process by name; the rule is in the script,
  not in prose.
- **Batches of ten, lint after each batch.** A failing note is rewritten once with the lint output
  attached; a second failure parks it in the inbox with the reason. If more than a third of a batch
  parks, the run stops and says so.

## 5. The session note

Sixty to a hundred lines. The frontmatter and the lists in it come from the scaffold step for free;
the six sections and the receipts come from the worker.

```markdown
---
title: <what the session did, stated as a claim, one line>
kind: session-note
provenance: distilled
verified: true
date: <session date>
project: <slug>
session: <id>
transcript: <backup path>
turns: <n>
duration: <h:mm>
commits: [<hash>, ...]
touched: [<file or symbol>, ...]      # from Read/Edit/Write tool inputs, deduped, at most ~40
subsystems: [<terms>]                 # derived from the touched paths
---
## Asked
<what the owner wanted, two to four lines, in the session's own words>
## Built
<what landed: files, passes, scripts, with the commit each sits in>
## Decided, and why
<each decision one paragraph: the reason, not just the outcome>
## Broke, and how it was fixed
## Measured
<numbers with their gate or script name>
## Open
<what was left; what the session said should happen next>
## Receipts
- `<session id>` — "<verbatim quote>"
- ...   (five to ten; every quote must appear verbatim in the view or the note fails lint)
```

`touched` and `subsystems` are what the recall hook matches when the owner is back in the same
part of the code. A fifteen-line summary without them never surfaces; that is why the shape is
this size.

### Scaffold sketch

A starting point, not a tested tool. Transcripts are JSON lines; each line is a message, and tool
calls carry their inputs. Adapt the field names to your harness and print one line of real data
first to confirm them.

```python
#!/usr/bin/env python3
"""Emit the frontmatter scaffold for one session transcript (JSONL)."""
import json, re, sys
from collections import OrderedDict
from pathlib import Path

CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|[_\-. ]+")

def stems(path):
    base = Path(path).stem
    return [s.lower() for s in CAMEL.split(base) if len(s) > 2]

def main(transcript):
    touched, commits, turns, first, last = OrderedDict(), [], 0, None, None
    for line in open(transcript, encoding="utf-8", errors="replace"):
        try:
            m = json.loads(line)
        except ValueError:
            continue
        ts = m.get("timestamp")
        first, last = first or ts, ts or last
        if m.get("type") == "user":
            turns += 1
        for block in (m.get("message") or {}).get("content") or []:
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            inp = block.get("input") or {}
            fp = inp.get("file_path") or inp.get("path")
            if fp:
                touched[Path(fp).name] = True
            cmd = inp.get("command") or ""
            for h in re.findall(r"\[[\w./-]+ ([0-9a-f]{7,})\]", cmd):
                commits.append(h)
    subs = OrderedDict()
    for name in touched:
        for s in stems(name):
            subs[s] = True
    print("touched:", list(touched)[:40])
    print("subsystems:", list(subs)[:40])
    print("commits:", commits)
    print("turns:", turns, "first:", first, "last:", last)

if __name__ == "__main__":
    main(sys.argv[1])
```

## 6. Receipts and lint

Every model-written note that claims `verified: true` carries receipts: a source path per claim
for compressions of the owner's own documents; a commit hash, number or gate name for measured
facts; a session id plus a verbatim quote for distilled sessions. The lint is mechanical and
model-agnostic:

- every quoted literal of fifteen or more characters appears verbatim in the cited source;
- every cited path exists and, for raw sources, resolves inside `Raw/` with exact casing;
- every cited session id exists in the session index;
- ISO dates and specific numbers in the note appear in the source.

A note that cannot pass is not a failure of the system; it is an `assisted` note and goes to the
inbox unverified. The lint is what makes a cheaper model safe.

## 7. Landing rules

| Output | Lands in |
|---|---|
| session note | `Wiki/sessions/` |
| a cross-session learning from a flagged session | `Wiki/<domain>/`, receipted |
| a paper card (if cards are on) | `Raw/papers/` |
| a proposal to a charter | `+Inbox/` as `kind: proposal` (ethos.md) |
| anything without receipts | `+Inbox/` as `assisted` |

Never to `Ethos/`. Never to `Raw/` outside the pipeline folders. Never to the founding documents.

## 8. End of run

Rebuild the index. Run the slate check once and print its hit rate beside the last one. Write one
run note to the inbox: what landed by class, what was parked and why, proposals written, ideas left
open, the hit rate, the tokens actually spent. Move the marker. Archive each distilled transcript.
If a view of the vault exists, its watcher sees the rebuild and refreshes on its next open.

## 9. Guardrails written into the routine

Never run without the estimate step. Never start a GPU extractor while the machine's real work is
running. Never edit the charters, the raw folders outside the pipeline, or the founding documents.
Never the largest model for workers. Never schedule it.

## 10. Pilots before scale

- **Shape pilot:** five sessions. Two questions: does a query about the session's subject return
  the note in the top five, and does the note answer "what did we decide". Adjust the shape once,
  then run the backlog.
- **Extraction pilot:** two equation-heavy papers through each extraction method; equations checked
  by eye against the PDF; the per-paper rule recorded.
- **Card pilot:** three cards, measured by the lift test (measurement.md). Full digest only if the
  lift is real.
