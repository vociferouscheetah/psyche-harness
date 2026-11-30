---
name: living-research
description: Use when a coding agent keeps re-searching papers, past sessions or prior research it has already seen; when a markdown or Obsidian vault exists but sessions never cite it; when PDFs are invisible to the agent's search; when an approval or decision queue over the vault has become a backlog nobody reads; or when someone asks for an "LLM wiki", "second brain", "living brain" or "research memory" that stays cheap on context and can be measured without hand scoring.
---

# Living Research

A local research memory for a coding agent, built on a folder of markdown, a keyword index, one
prompt hook, one distillation routine, a handful of charters, and two zero-token measurements.
No daemon, no vector database, no approval queue.

## Overview

**The purpose in one sentence:** when the owner or the agent is working on anything, the relevant
prior research, papers, past sessions and the owner's own conventions are already in reach, without
searching, without re-learning, and without the system asking for the owner's attention.

Every piece of the system exists to serve that sentence. A piece that does not serve it is deleted,
not kept. The design came out of a first version that had every organ a second brain is supposed to
have, and the lesson of that version is the core principle here:

> **Knowledge compounds; ceremonies decay.** Put the human gate on a few charters, never on volume.
> Measure from real work, never from a ritual the owner has to perform.

A development session asks three questions. The system answers two of them; a code-symbol tool
answers the third and is out of scope here.

| Question | Answered by |
|---|---|
| Where is it in the code? | a symbol index or plain grep (not this skill) |
| Why did we decide it this way, and what did we learn last time? | distilled session notes, wiki notes, the charters |
| Is it correct against the source? | the papers, indexed by page, read by page |

## When to use

- The agent re-derives something the owner researched months ago, or re-reads a paper it summarised
  last week.
- A vault exists, the index exists, but the agent "forgets" to search it. (The fix is the hook, not
  a louder instruction.)
- Papers, slides and books sit in PDFs that no search reaches.
- Past agent sessions expire from the harness's transcript folder before anything was learned from them.
- An earlier "second brain" grew a decision queue, a scoring ritual, or nightly jobs, and the owner
  stopped using it.

**Do not use** for a single project's conventions (that belongs in the project's own instruction
file), for a team wiki with many editors, or when the corpus is under a few hundred short notes (grep
alone is fine there).

## The system at a glance

| Layer | What it is | Mechanism | Cost per use |
|---|---|---|---|
| Record | a folder of markdown with a few conventions | Obsidian-style vault; git; frontmatter; wikilinks | zero |
| Index | BM25 over every note and every PDF page | SQLite FTS5, derived, self-healing | milliseconds |
| Recall, automatic | up to five one-line pointers at the top of every prompt | a prompt-submit hook calling the index | about 350 tokens |
| Recall, deliberate | locate, open, read the relevant section | a skill with a three-read budget | a few reads |
| Distillation | sessions, papers and drops become notes with receipts | an on-demand routine, one worker per item | tokens, estimated first |
| Charters | the owner's conventions, five documents, owner-edited | a small page; sessions propose, the owner rules | zero |
| Measurement | does recall save re-search; did a change regress | one line per session; a check run on change | zero |
| View (optional) | the vault drawn as topic bodies | see the `living-brain` skill | zero |

The index, the hook and the deliberate-recall skill are already packaged generically in the
`../vault-recall/` folder beside this one, and the optional map in `../living-brain/`. This skill
assumes that first layer exists and describes what goes on top of it and around it. Build order and
the full specification are in `references/`.

## The rules that keep it simple

1. **Nothing is scheduled except what costs nothing.** The index rebuild and a transcript backup
   run nightly. Distillation, checks and reviews run when the owner decides. Skipping a month makes
   the next run bigger and nothing else.
2. **One file per worker, one worker per item.** Distillation fans out, but no two workers touch
   the same path, so there is no shared state and nothing to coordinate.
3. **Receipts or the inbox.** A model-written note that quotes its sources verbatim, with the
   quotes checked mechanically, lands as verified. A note that cannot is marked unverified and lands
   in the inbox. Importance is not the test; checkability is.
4. **Sessions propose; the owner rules.** The charters are the only documents an agent may not edit.
   Everything else an agent writes is knowledge the index can surface and the owner never has to
   approve.
5. **Measure from use.** One line per session says how often a surfaced pointer was actually opened.
   A fixed set of real prompts with expected sources says whether a change regressed recall. No
   secret answer key, no human scoring, no judge model by default.

## Build order

1. **Record and index.** Vault conventions, the index, the hook, the recall skill. Run the
   `vault-setup` skill in `../vault-recall/`.
2. **Distillation.** The routine, the session-note shape, the lint. Run it once on the backlog.
3. **Papers.** Extract every PDF to one small file per page inside the vault; the index picks them
   up unchanged. Cards summarising papers come later, and only if a measurement says they add value.
4. **Charters.** The five documents and the page that shows, edits and applies proposals to them.
5. **Measurement.** The per-session usage line and the on-change check, then the two hook
   improvements they make safe to ship.

Each step is shippable alone, and steps 1 to 3 already deliver the purpose.

## Common mistakes

| Mistake | What happens | Do instead |
|---|---|---|
| A human approval queue over distilled notes | hundreds of pending cards, one keystroke ever, the owner stops opening the page | gate only the charters; let notes land by receipt |
| Hand-scored regression questions with a secret key | scored twice, then never; the key leaks into the index and into run logs | an on-change check with expected sources, no answers |
| Nightly everything | the machine churns, the owner sees noise, the GPU is busy when it matters | nightly only the free steps; everything else on demand |
| Logging every tool call | megabytes nobody reads | one line per session, written at session end |
| A vector database first | a daemon, VRAM held, and worse recall than BM25 on a corpus of this size | BM25 first; dense search as a deliberate tool for paraphrase only |
| Session summaries of fifteen lines | not queryable; the note never surfaces | sixty to a hundred lines with a free header of files and symbols touched |
| Whole-document notes of hundreds of kilobytes | BM25 dilutes a new section into nothing | one note per topic; one file per PDF page |
| The live-session feed written into the record | the agent's own questions become their own nearest neighbours | the feed stays out of the index; only distilled notes enter |
| A bridge that quotes the last prompt into notes | regression questions leak into the corpus | the bridge writes titles, counts and timestamps, never prompt text |
| Trimming knowledge to save tokens | the model cannot derive what was trimmed | trim instructions hard; never trim knowledge |

## References

- `scripts/` — the organs, generalised on a vault path: the session harvest, the transcript view
  maker, the receipt lint (with its vendored MIT checker), the slate check, the nightly commit with
  transcript backup, the folder mirror, and the chat-export extractors, with a README that says
  what each is for and how to install and schedule them. Working sketches: the contract in each
  docstring is the thing to keep; the code can be rewritten to fit.
- `references/architecture.md` — the full specification: folders, note kinds, provenance, the index,
  the hook contract, the deliberate-recall skill, sources to ingest first, two-track retrieval,
  Windows notes, what is never built.
- `references/vault-claude-md.md` — the receipted write contract as a ready-to-paste CLAUDE.md
  section, replacing the kit's inbox-only one once distillation starts.
- The sibling skills `../distill/` (the routine as a procedure) and `../research-topic/` (building
  a topic folder from docs, videos, papers and notes, which then mirrors into the vault).
- `references/distillation.md` — the routine: scope by marker, zero-token steps, estimate and go,
  workers, the session-note shape, receipts and lint, landing rules, the end-of-run note.
- `references/papers.md` — PDFs to page files: select, extract, export, the equation question, the
  locate-read-deeper skill section, and when cards are worth it.
- `references/ethos.md` — charters, proposals and ideas: the shapes, the page, the write contract.
- `references/measurement.md` — the usage line, the slate check, and the one-use lift test.
