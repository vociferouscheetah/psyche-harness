---
name: research-topic
description: Use when someone asks to research a topic, learn a tool, library, language, plugin, technique or field, or make the agent good at one, usually with a long prompt and a pile of links or file paths (documentation sites, GitHub repositories, YouTube videos or playlists, papers, textbooks, courses, forums, folders on disk). Also when an agent opened in a project folder keeps answering from general knowledge instead of the actual docs and videos.
---

# Researching a topic into a folder

The owner gives you a topic, usually in a long prompt with links and file paths mixed in: a
docs site, a playlist, a few videos, some papers, a repository, a folder of their own notes.
You research it the way a deep-research run would, with helpers, following what you find,
and you leave behind a folder of markdown notes plus one `CLAUDE.md` that indexes them. That
folder is what makes every later session in it good at the topic.

This is loose on purpose. There is no fixed procedure, no questionnaire, no plan to approve.
There are a few things that make the result worth keeping, and one real limit.

## What the result looks like

- **Markdown notes**, one per source or group of related sources, in whatever folders make
  sense for the material: `docs/`, `videos/`, `papers/`, `community/`, or just the folder
  root for a small topic. Only folders that get notes exist.
- **`CLAUDE.md`** at the folder root, written last: what this folder is and what it was built
  from, which note answers which kind of question, the order to trust sources in when they
  disagree, and what could not be read. It is the file the next session reads first. A run
  without it is not finished. (If the harness reads `AGENTS.md` instead, write that too.)
- **`KNOWLEDGE_GUIDE.md`**, only for a large topic with many notes from several kinds of
  source, where a single consolidated handbook helps more than the notes alone. Never a
  folder of chapters. `CLAUDE.md` points at it.
- The saved sources in `_raw/`, so claims can be checked and the run repeated.

## How it starts: two short messages, then the work

**First message, when the skill is invoked:** one or two lines. Ask the owner to say what they
want researched and what for, and to paste any links or paths they have: docs, videos or a
playlist, a repository, papers, folders on their computer. Nothing else. Do not list options yet.

**Second message, after they answer:** repeat back in a few lines what you understood, the
topic, the aim, and the sources you will start from and widen out from, so a misreading is
caught now. Then offer the helper choice and wait for it:

```
Helpers
  recommended:   6 on Opus 5.5 at high      (Max 5x; keeps the five-hour window comfortable)
  larger fan-out: up to 20 on Sonnet 5.5     (faster, wider; uses the window and the week faster)
  your call:     name any number and model, and I will use it
```

Sub-agents are what hit the subscription's five-hour limit, so the recommendation keeps the
count to the plan. The owner can always override it, and the override is theirs to make, not
yours to refuse. One good reason to go large: the week's allowance resets soon and there is
usage left, so a wide fan-out spends it on something that lasts. If the owner has not said
which plan they are on, ask that one thing in the second message.

| Plan | Recommended, on Opus 5.5 at high | Larger fan-out, on Sonnet 5.5 |
|---|---|---|
| Pro | 2 at a time | up to 10 at high |
| Max 5x | 4 to 6 | up to 20 at max |
| Max 20x | 8 to 12 | up to 20 at max |
| API credit | 8 to 12 | as the dollar cap allows |

Papers, textbooks and mathematical material run at max effort on whichever model is chosen.
Never fan out the largest frontier model. Details and the API alternative are in
`references/tiers.md`.

## How the research goes

**Start from what was given, and widen.** Open every link and path in the prompt. Follow what
they lead to: the channel behind a video, the playlist a video belongs to, the docs a video
mentions, the repository behind the docs, the papers a page cites, the forum thread where the
tool's users argue. Search for what the prompt did not mention when it matters: the official
docs if the owner gave a tutorial, the changelog if the version matters, the best-known talks.
Many sources are fine; that is the point. Keep the widening sensible for the plan: on Pro that
is a handful of extra sources, on Max 20x dozens.

**Save the sources before reading them.** Fetch pages to text, download videos with their
captions, keep PDFs, clone repositories shallowly, copy local folders. Helpers read the saved
copies. That keeps every claim citable and lets a run be repeated or resumed. Playbooks per
kind of source, including YouTube transcripts without captions, pages that block fetchers, and
PDFs with equations, are in `references/sources.md`.

**One helper per source or coherent group, one note each.** About an hour of reading per
helper is the right size: one video, one video part of a long talk, a handful of docs pages,
one paper, one chapter. Give each helper the brief in `references/briefs.md` or your own
version of it. The notes are the product, so the brief's rules are the ones that matter:

- Complete, not brief. A note is a superset of its source: every parameter, step, number,
  name, hotkey, caveat and version note. Tables copied whole.
- Exact names in backticks; every claim cites the file, page or timestamp it came from.
- After the facts, the why and the likely mistakes, with inferences marked as inferences.
- Recipes as numbered steps wherever a source demonstrates a workflow.
- Open questions at the end. A source that could not be read is named, never dropped silently.
- Videos: the transcript and the frames, with focused re-reads of the dense moments.

**Let the helpers' findings feed the next round.** Each note ends with the links it met that
were outside its assignment. Gather those, and if they are worth it, run another round. Stop
when the notes stop turning up new sources or the plan's window says so.

**Write `CLAUDE.md` last**, from the notes' headings, then spot-check: a few citations per note
resolved to the saved source at that page or timestamp, tool-specific names checked against the
docs, recipes marked grounded, adapted or proposed. Tell the owner what landed, what could not
be read, and: *next time, open the terminal in this folder.*

## Afterwards

Sessions opened inside the folder answer from the notes first and cite them. When the vault is
set up, add the folder to the mirror list and its prose joins the vault overnight; `/distill`
can write vault notes from it later. Media, caches and downloads never enter the vault.

## Things that go wrong

| Mistake | Fix |
|---|---|
| Twenty Opus helpers on a Pro plan, unasked | the window is gone in minutes; recommend two, offer the Sonnet fan-out, let the owner choose |
| Refusing the owner's larger fan-out | the allowance is theirs; say what it will cost in window and week, then do it |
| Helpers read the live web instead of the saved copy | claims lose their citations and the run cannot be repeated |
| One helper, twenty sources | completeness dies; one source or group per helper |
| Summaries instead of notes | the brief says superset; a summary loses the parameter you needed |
| Video notes from the transcript alone | read the frames too, and re-read the dense moments |
| A guide folder stamped out for every topic | the notes are the guide; `CLAUDE.md` indexes them |
| No `CLAUDE.md` | the next session never finds the notes |

## References, all optional help rather than procedure

- `references/briefs.md`: a helper brief that has produced good notes, the `CLAUDE.md` shape,
  the optional knowledge-guide brief, a README shape for folders people will read.
- `references/sources.md`: how to capture each kind of source, and workarounds when a source
  resists.
- `references/tiers.md`: helper counts, model and effort per plan, and the API alternative.
