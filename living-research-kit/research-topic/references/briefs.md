# Briefs and templates

Fill the brackets; keep the rules. These are the documents that made the good research
folders good. Paths are examples.

## 1. `_orchestration/PLAN.md`

```markdown
# [Topic] research swarm: plan

Date: [date]. Orchestrator: [model]. Workers: [model], one per assignment. Shared brief: AGENT_BRIEF.md.

## Inventory
- docs site: [n] pages captured to _raw/docs/ ([n] node/API reference pages, [n] guides)
- repository: [url] at [commit], docs/ and examples/ captured to _raw/repo/
- videos: [n] videos ([n] from the official channel, [n] talks) captured to _raw/videos/<slug>/
- papers: [n] PDFs captured to _raw/papers/ (per-page text where extracted)
- community: [n] forum threads / issues / chat digests to _raw/community/
- local: [what was already on disk and where]

## Assignments
| ID  | Output file                                    | Sources (raw files this worker owns) |
|-----|------------------------------------------------|--------------------------------------|
| D01 | docs/01-getting-started-and-core-concepts.md   | docs__getting-started__*.md (4), docs__core-concepts__*.md (5) |
| V01 | videos/01-setup-and-navigation.md              | videos/intro-01, videos/intro-02 |
| V17 | videos/talk-2025-part1.md                      | videos/talk-2025 0:00-14:30 |
| P01 | papers/author2024-short-title.md               | papers/author2024.pdf (pages 1-12) |
| C01 | community/01-forum-and-issues-digest.md        | community/*.md |

## Phase 2 (after all helpers return)
CLAUDE.md from the notes' headings (template in briefs.md). KNOWLEDGE_GUIDE.md: [yes / no, and why].
```

## 2. `_orchestration/AGENT_BRIEF.md`

```markdown
# [Topic] research swarm: shared agent brief

You are one research agent in a swarm. Read this whole file before starting your assignment.

## Mission
Build a teaching-grade knowledge base about [Topic]: [one sentence on what it is]. The reader
of your notes is a future agent session that must teach the owner [Topic] and build with them.
That session has no web access to these sources and has never seen the software. Therefore:

- Completeness beats brevity. Your notes are a SUPERSET of your sources. Never summarise away
  a parameter, a step, a number, a hotkey, a name, a caveat or a version note. Reproduce
  parameter tables in full. If a presenter changes a value and says why, write it down.
- Precision. Exact names in `backticks`. Distinguish [the tool]'s own things from the host
  application's. State which version a source describes; the software changes between versions.
- Understanding, not transcription. After the raw detail, explain: why it works this way, how
  it connects to other concepts, what you would tell a student, what mistakes are likely.
  Mark your own inferences `(inference)`.
- Recipes. Wherever a source demonstrates a workflow, write "Recipe: ..." as numbered,
  reproducible steps with the values used.
- Open questions. End with a section listing anything ambiguous, contradictory or unexplained.

Work at maximum thoroughness. Do not stop early. Do not skip items in your assignment. If
something fails, try another route; if it truly cannot be done, say so in your final report.
Never silently drop a source.

## Environment
- Knowledge base root: [absolute path]
- _raw/docs/: every docs page as clean markdown, `docs__<section>__<page>.md`, first line `# SOURCE: <url>`
- _raw/videos/<slug>/: video file, captions (.vtt), info json, and frames/ once extracted
- _raw/papers/: PDFs and, where extracted, one text file per page
- Your finished note goes ONLY to the path in your assignment. Write nothing else anywhere.
- Tools: [the Read tool for files; the watch/frames script; curl or a readability tool for a
  truncated page; ffmpeg for frames]. [Any harness-specific rules, e.g. scripts must be written
  to a file and run, not pasted as heredocs.]

## Procedure for docs and site assignments
1. Read every raw file in your assignment. A file under ~400 bytes is probably a stub on the
   live site: re-fetch it once and note "stub" if it stays empty.
2. View the images: fetch each `![alt](url)` to scratch and read it; for GIFs extract 3-4 frames
   first. Describe what each image shows and what it teaches.
3. Follow internal cross-links inside your assignment; outside it, note the link, another
   worker covers it.
4. Write your note.

## Procedure for video assignments
1. Run the frames script on the pre-downloaded video (never re-download) at a resolution where
   UI text is readable. Read the timestamped transcript and EVERY frame, in batches, aligned
   to the transcript.
2. Then go deeper: find the moments that matter (a parameter panel edited, a graph shown, a
   result in the viewport, "as you can see", "notice") and re-run focused on each span. At
   least two focused passes per video with dense UI; dozens to a hundred frames per video.
3. Write your note with timestamps on every claim.

## Procedure for paper assignments
Read the whole paper. Note: the problem, the method, the key equations (as LaTeX, with their
equation numbers and pages), the results with their tables, the limitations the authors admit,
and what it bears on in the owner's work. Cite page numbers. Then recipes if the paper describes
an algorithm, as steps.

## Note format
```
# [Assignment title]
Sources: [list, with urls or paths]   Version described: [x.y]   Written: [date]

## Overview (what this covers, in three lines)
## [Sections that follow the material's own structure]
   ... with `exact names`, tables in full, [citations] on every claim
## Recipes
## Common mistakes and gotchas
## Open questions
```
Final report to the orchestrator: the path written, its size, a ten-line summary, and anything
you could not cover.
```

## 3. `_orchestration/KNOWLEDGE_GUIDE_BRIEF.md` (optional: large, mixed-source topics only)

```markdown
# [Topic]: knowledge guide brief

Read AGENT_BRIEF.md first for the mission and environment. The helpers produced detailed notes
([size]) under docs/, videos/, papers/, community/. They are exhaustive but fragmented by
source and by version. Your job is ONE file, KNOWLEDGE_GUIDE.md, at the folder root: the
consolidated handbook a future session reads to teach the owner and build with them. CLAUDE.md
will point at it as the place to start.

## Rules
1. Current-version-first, history-aware. Describe how things work now; where older material
   differs, say so in a "Version notes" box. Never present old behaviour as current.
2. A superset of the notes' substance. Every parameter table, recipe, gotcha, hotkey, number and
   quote that matters appears. A large file is fine; a thin one is a failure.
3. Organise by concept, not by source. Merge what docs, videos and papers say about one thing
   into one place. Cite inline: `[docs/06 §Grow]`, `[v07-03 @2:15]`, `[paper-x p.7]`.
4. Resolve or flag conflicts: which source is more current or authoritative and why, or list
   under Open questions.
5. Teach. A Mental model section first (why it works this way), then the reference, worked
   recipes with values, Common mistakes and fixes, Exercises (3-6 concrete tasks with expected
   outcomes), Open questions.
6. Read the notes completely; grep the raw sources only when a note is ambiguous.

## Output
KNOWLEDGE_GUIDE.md at the folder root. Final report: size, ten-line summary, the conflicts you
resolved, what you could not cover.
```

## 4. `README.md` (the human entry)

```markdown
# [Topic] knowledge base

[Two sentences: what this is, who it is for, what it was built from: n docs pages, n videos,
n papers, n forum threads, captured on date.]

## Where to start
- CLAUDE.md: the index, and the table of which note answers which question.
- KNOWLEDGE_GUIDE.md, if present: the consolidated handbook.

## Folder map
| Folder | Contents |
|---|---|
| docs/ | notes per docs section |
| videos/ | notes per video, with timestamps |
| papers/ | notes per paper, with page numbers |
| community/ | forum, issue and web research digests |
| _raw/ | the captured sources, never edited |
| _tools/ | the scripts that built this |

## Conventions
- Exact names in backticks; version differences flagged in place.
- Citations: `[docs/06 §x]`, `[v03 @12:40]`, `[paper p.7]`.
- Recipe status: grounded (shown on camera or documented), adapted (changed for the current
  version), proposed (built from documented behaviour, untested).

## Provenance and gaps
[What failed, what was skipped, what is version-sensitive and dated.]
```

## 5. `CLAUDE.md` (the agent entry: this is what makes later sessions use the folder)

```markdown
# [Topic] knowledge base: context for the agent

This folder is the owner's study and reference set for [Topic]. The goal is [one sentence].
Installed: [version]. Most sources describe [versions]; check the version notes before
trusting one.

## Answer from this folder first
When sources disagree, trust them in this order: [installed reference or live catalog] >
[official docs mirror] > the guide and recipes > video notes > web reports. Never invent a
name, parameter, flag or menu item. Cite the file (and the timestamp or page) an answer came
from. If this folder does not cover a question, say so, then answer from general knowledge
and mark it as such.

| Question | Go to first | Then |
|---|---|---|
| What does X do, what are its parameters? | `grep -n "^## X" docs/*.md` | the docs mirror page in _raw/docs |
| How do I make Y? | the video note that demonstrates it (videos/) | KNOWLEDGE_GUIDE.md §recipes, if present |
| Why does Z behave this way? | the docs note for Z | papers/ |
| What changed between versions? | community/ changelog digest | docs/ version notes |
| Which video shows W? | grep videos/*.md for W | the transcripts in _raw/videos |

## Map
[One line per note and per folder. If KNOWLEDGE_GUIDE.md exists, it is listed first as the place to start.]

## Conventions
[Same as README, plus any harness rules: scripts to files, read with the Read tool, etc.]
```
