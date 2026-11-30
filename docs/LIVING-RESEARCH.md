# Living Research: how the pieces feed each other

Psyche is the cockpit; the vault is the memory. This page explains how the
[Living Research Kit](../living-research-kit/), the Queue, the Ledger and a plain markdown vault
fit together so that every agent you run starts from what you already know, the vault gets better
the more research you do, and Siela can draw all of it.

The idea underneath is Andrej Karpathy's "LLM wiki": an agent should not only *search* your
sources, it should keep *compiling* what it learns into tidy, cross-linked notes with citations.
Everything here is plain markdown on your own disk: no vector database, no cloud, no daemon
watching your notes.

```
   research-topic ─┐                                      ┌──► recall hook: pointers on every prompt
   agent sessions ─┼──► Raw/  +Inbox/ ──► distill ──► Wiki/ ┤      (vault-recall, BM25 index)
   PDFs (by page) ─┘   (the material)   (/distill or     │  └──► Siela: the map of what you know
                                          the Queue)     │
                               ▲                         ▼
                               └──── the Ledger ◄── the few things that need you:
                                   (your rulings)   pending rules, unverified notes, inbox drops
```

## 1. The vault: the record

A vault is a folder of markdown notes. An Obsidian vault works as-is, and Obsidian itself is
optional: agents read and write these files directly. The kit's layout:

| Folder | Holds |
|---|---|
| `Raw/` | material as captured: research folders, session transcript views, PDF pages |
| `Wiki/` | distilled knowledge: one note per topic, session notes, each with sources |
| `Ethos/` or `Doctrine/` | your rules and conventions; agents propose, you decide |
| `+Inbox/` | drops: captures, reports, and notes that could not be verified |
| `99-Meta/` | scripts, the index, logs and receipts |

Every note carries a little frontmatter, most importantly `provenance` (authored by you,
assisted, or distilled by an agent) and `verified`. Psyche itself writes into the vault through
exactly three doors: drops into `+Inbox/`, the session notes the bridge writes, and the edits you
make in the Ledger. It never writes knowledge on its own.

## 2. Research comes in

- **`/research-topic`** (a kit skill) researches one subject with a small swarm of agents: it reads
  the docs, videos, papers and repositories you point at, follows what they lead to, and leaves a
  topic folder of notes that mirrors into `Raw/research/`.
- **Agent sessions.** `bridge/bridge.py` runs every minute and writes one note per Claude Code
  session into `Wiki/sessions/live/`: titles, counts and timestamps, never your prompt text. That
  feed is what Fleet and the away brief read. The feed is not the record, so it stays out of the
  index (setup step 4); distillation is what turns a session into knowledge.
- **Papers.** The kit extracts each PDF into one small file per page inside the vault, so a keyword
  search can land on the exact page.

## 3. Distill: from material to knowledge

**`/distill`** (a kit skill) turns what has piled up since its last run into notes with receipts.
It does the free steps first (catalogue the sessions, mirror approved folders, make transcript
views), estimates the token cost and asks, then runs one worker per item, each writing one note.
A note that quotes its sources verbatim, with the quotes checked mechanically, lands in `Wiki/`
as verified. A note that cannot be checked lands in `+Inbox/` as unverified. Importance is not
the test; checkability is.

**Through the Queue.** You do not have to remember to type `/distill`. A job file in `queue/jobs/`
runs an agent headless on a schedule, with a model, turn and time limits, and a stop condition it
must meet. Three presets ship in `queue/presets/`:

| Preset | Schedule | Leaves behind |
|---|---|---|
| `doctrine-distill` | weekly | draft rules distilled from the week's flagged sessions, in `Doctrine/_drafts/` |
| `overnight-review` | daily | a review of the last day's sessions and commits, in `+Inbox/` |
| `research-fanout` | by hand | a question fanned out to parallel agents and synthesised, in `+Inbox/` |

The queue is disarmed until you arm it ([`queue/ARM.md`](../queue/ARM.md)): the runner refuses to
execute anything while the destructive-command guard (`dcg`) is missing from your PATH, and nothing
runs on a schedule until you register the scheduled task that calls it. Each run leaves a receipt
in `queue/runs/`. The Queue page shows the jobs, the presets and the arming state.

## 4. The Ledger: the human gate, kept small

Knowledge compounds; ceremonies decay. If every distilled note waited for your approval, you would
stop opening the page within a week. So almost everything lands without you, and the Ledger shows
only what genuinely needs a human:

| Waiting | Your keystroke | What it does |
|---|---|---|
| a pending rule in `Doctrine/*.md` | adopt / strike | rewrites that entry's `**Status:**` line |
| a note in `Wiki/` marked `verified: false` | verify | flips it to `verified: true`, inside the frontmatter only |
| a drop in `+Inbox/` | dismiss | moves it to `.trash/` |

Every action is an exact-string edit to one file. It is shown as a dry-run diff first, and refused
unless its receipt line can be written to `99-Meta/logs/ledger.log` before anything changes.

**Drafts are promoted by hand.** The `doctrine-distill` preset writes to `Doctrine/_drafts/`, which
the Ledger never reads. To rule on a draft, copy it into a `Doctrine/*.md` file under a `##` heading,
with the status line exactly as shown; the card shows the decision, the why and the receipt count:

```md
## Prefer keyword search over a vector store for a single-user vault

**Decision:** Index the vault with SQLite FTS5; add embeddings only if recall measurably misses paraphrases.

**Why:** BM25 costs nothing at query time, needs no server, and held up on the slate check.

**Receipts:**
- `abc-123` — "the slate check stayed green with keyword search alone"

**Status:** adopted-pending
```

**Why this improves retrieval.** Recall can only be as good as what is in the vault, and your
rulings are what keep it trustworthy. A dismissed drop moves to `.trash/`, which the index skips, so
it stops competing with real notes. A verified note says so in its frontmatter, which the agent
reads when it opens the note. An adopted or struck rule says which, so an agent following your
conventions follows the current ones. And because notes in `Wiki/` get a score bonus in the index,
distilled, checked knowledge outranks raw captures and inbox drops. The more research you distill
and the more you rule, the better what surfaces.

> **A seam to know about.** The kit keeps its charters in `Ethos/`, with its own proposal format
> ([`living-research/references/ethos.md`](../living-research-kit/living-research/references/ethos.md)).
> Psyche's Ledger reads rule files in `Doctrine/` whose entries carry a `**Status:**` line. The
> wiki and inbox doors fit the kit's layout as-is; if you adopt `Ethos/`, the doctrine door
> (`ALLOWED_ROOTS` and the parser in `server/src/routes/ledger.js`) is the one place to adapt.

## 5. Recall: the LLM wiki in every prompt

This is where the vault pays off, and it is the kit's foundation: install
[`vault-recall`](../living-research-kit/vault-recall/) first.

- **The index.** `vault_index.py` builds a SQLite FTS5 (BM25) keyword index over every note and
  every PDF page: milliseconds per query, on your machine, rebuilt from the files whenever they
  change.
- **Automatic recall.** A prompt-submit hook puts up to five one-line pointers to relevant notes at
  the top of every prompt you send, about 350 tokens. The agent cites what you already know
  instead of re-deriving it.
- **Deliberate recall.** The `vault-recall` skill locates, opens and reads the right section when a
  pointer is worth following, with a budget of three reads.

**It improves the more you do.** Every research run adds sources; every distillation turns them
into dense, cited notes; every Ledger ruling sharpens what can be trusted. Measurement keeps that
honest without ceremony: one line per session records how often a surfaced pointer was actually
opened, and a fixed slate of real prompts with expected sources tells you whether a change made
recall worse ([`measurement.md`](../living-research-kit/living-research/references/measurement.md)).

## 6. Siela: seeing what you know

The [`living-brain`](../living-research-kit/living-brain/) skill draws the vault as a living map:
topic bodies sized by how much real knowledge sits behind them (what the same index returns for
each topic), wires derived from the notes two topics share, impulses travelling the wires, and
unformed dendrites reaching into what you have not learned yet. `references/extract.py` turns the
vault into the map's data, and `references/starter.html` is a runnable skeleton renderer.

Psyche's Siela page shows that starter, with invented data, until you build your own. Because the
map is drawn from the same index the agents recall from, it grows as the vault grows.

## Setting it up, in order

1. Read [`living-research-kit/TUTORIAL.pdf`](../living-research-kit/TUTORIAL.pdf).
2. Run the `vault-recall` setup inside your vault: the index, the hook and the recall skill.
3. Point `vaults` in `psyche.config.json` at the vault, then start Psyche.
4. Schedule `bridge/bridge.py` every minute so sessions reach the vault, and add the line
   `Wiki/sessions/live` to `.vault-recall/ignore.txt` so the live feed never enters recall.
5. Research something with `/research-topic`; run `/distill` when material piles up.
6. When you trust a distill or review job, copy its preset into `queue/jobs/`, enable it, and arm
   the queue.
7. Open the Ledger when the status bar shows a number.
8. Build your Siela with the `living-brain` skill.
