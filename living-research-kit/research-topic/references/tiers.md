# How many workers: subscription tiers, models and budgets

Two limits govern a swarm on a Claude subscription: the five-hour window and the weekly
allowance. Concurrency is almost never the limit; the harness can run far more sub-agents at
once than a subscription can pay for in a window. So the numbers below are about how much
reading a tier can absorb before it stalls, not about what the machine can run.

These are starting points. The status line shows the five-hour and weekly percentages after
the first response in a session; run one batch, read those two numbers, and scale the next
batch from what they say. Nothing here replaces that measurement. The skill prints its plan
(workers, model, effort, batches) before anything runs, so the owner sees these numbers every
time.

## The recommendation, and the larger fan-out

| Subscription | Recommended: helpers at once, Opus 5.5 at high | Larger fan-out: Sonnet 5.5 | What a day looks like on the recommendation |
|---|---|---|---|
| Pro | 2 | up to 10 at high | one small batch per five-hour window; a 30-source topic takes three or four days of windows; capture everything first so no window is spent downloading |
| Max 5x | 4 to 6 | up to 20 at max | a medium topic (a docs site plus a dozen videos) in a day across two or three windows |
| Max 20x | 8 to 12 | up to 20 at max | a full topic in a day; the limiter becomes the weekly allowance, so leave room for the week's other work |
| API credit | 8 to 12 | as the dollar cap allows | a dollar cap per run and per month in the runner; a one-line cost ledger per job |

The recommendation keeps the five-hour window comfortable. The larger fan-out trades that for
speed and breadth: Sonnet costs about half of Opus per token, so twice the helpers cost about
the same allowance per hour, but the window still fills faster and the week's allowance drains
sooner. Both are offered before anything runs, and the owner may name any number and model
instead; the skill states the cost in window and week, then does it.

**When to go large on purpose.** The week's allowance resets soon and there is usage left: a
wide fan-out turns it into notes that last instead of letting it expire. A topic with many
small sources (a docs site of two hundred pages, a long playlist) where each helper's job is
short. A deadline.

A worker that reads one video with frames is the most expensive kind of assignment, several
times a docs-pages worker. Count assignments by weight, not by number: on Pro, two video
workers can fill a window; on Max 20x, ten can.

## Model and effort

- **Default: Opus 5.5 at high effort for workers.** Reading sources and writing a faithful
  superset note is judgment work, and the notes are read many times afterwards, so the
  quality of the first pass pays back.
- **Opus 5.5 at max effort for papers, textbooks and advanced material.** Equations,
  derivations, dense methods sections and anything where a subtle misreading would poison the
  note. Also for the synthesis chapters that merge conflicting sources.
- **Sonnet 5.5 at high when the allowance is tight.** Docs pages, changelogs, forum digests and
  transcript-only video notes come out well on it. Say in the plan when a class is on Sonnet.
- **Never fan out the largest frontier model.** In the runs that shaped this skill, a fan-out
  of the largest model exhausted the whole weekly allowance twice before the swarm finished. The
  same swarm on Opus workers finished with allowance to spare.
- **The smallest model** only for mechanical pre-processing: cleaning a transcript, listing the
  headings of a page, deduplicating a URL list. Never for notes that must be complete.
- **The orchestrating session** stays on whatever model the owner runs by default; it counts,
  plans, dispatches, verifies, and resolves conflicts.

## Fitting a swarm into windows

- Capture first, at zero model cost, so a window is spent reading, not fetching.
- Batch assignments so a batch finishes inside a window with room left. A worker cut off by
  the window leaves a half note; the brief tells workers to write the note at the end, in one
  go, and the orchestrator re-dispatches anything missing.
- Between windows, run the zero-cost steps: frames extraction, PDF text, more capture.
- `CLAUDE.md` is one helper's work and always fits the same day. A `KNOWLEDGE_GUIDE.md`, when a
  topic earns one, is a second day's work on the smaller tiers; on Max 20x it follows the swarm
  the same day.

## The API alternative

When the subscription is tight or the topic is large, the swarm can run as headless jobs
billed to API credit instead: each worker is a separate `claude -p` process holding an API
key, the orchestrator a script. Per token at the time of writing, Sonnet costs about half of
Opus and the smallest model about a twentieth of Sonnet, so a docs-heavy swarm on Sonnet workers
is cheap in dollars and leaves the subscription for interactive work. Set a per-run dollar cap
and a monthly cap in the runner script; keep a one-line cost ledger per job. The brief and the
folder shape do not change.

## Harness settings worth knowing

- The maximum concurrent sub-agents is a setting in the harness; the default is well above
  anything a subscription window can feed. Lower it to the tier's number so a careless
  dispatch cannot drain a window in one shot.
- Sub-agents inherit the orchestrator's model unless the dispatch names one. Name it, and name
  the effort.
- A sub-agent that needs a tool loaded on demand (an MCP server, a deferred tool) must be told
  to load it; headless jobs do not see deferred tools unless the server is set to load always.
