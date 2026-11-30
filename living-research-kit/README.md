# Living Research Kit

## TUTORIAL

Open **TUTORIAL.pdf** in this folder first. Five pages: the words, the setup, what to do.

**What this is.** Instruction files, called skills, for an AI coding agent such as Claude Code or
Codex or Antigravity / Gemini / Grok. With them you can say "go research X for me" and come back to a folder of organised notes built from the docs, videos, papers and repositories you pointed at. An agent working inside that
folder is far better at X than one answering from memory, because the knowledge is right there on
your disk. X can be a tool you want the agent to use well, a library your project depends on, a
field you are studying, or something you are simply curious about.

**The five skills**

| Skill | You say | You get |
|---|---|---|
| `/research-topic` | type it in a topic folder, then say what you want | Give it a topic and any links or folders you have (docs, videos, a playlist, a repo, papers). It repeats back what it understood, recommends a helper count for your plan with a larger Sonnet fan-out as the alternative, then reads everything, follows what it leads to, finds more, and builds a folder of notes plus a CLAUDE.md that indexes them. |
| `/vault-recall` | run its setup once | Your notes searched automatically on every prompt, so the agent cites what you already know. |
| `/distill` | type it when things have piled up | Your past sessions and PDFs turned into notes with sources, whenever you feel like running it. |
| `/living-research` | give it to your agent | The whole system explained, with scripts, so the agent can build it around your vault. |
| `/living-brain` | "build the brain" | A map of what you know, drawn from the same notes. Optional. |

In Claude Code a skill is used by typing its name with a slash. Other agents keep their own skills folder and call them by name.

**How to start, five minutes**

1. Make a folder on your Desktop for the topic.
2. Open it, click the address bar at the top, type `cmd`, press Enter. A terminal opens in that
   folder. (Mac: right-click the folder and choose "New Terminal at Folder".)
3. Type `claude` or `codex` and press Enter.
4. Say what you want researched. Paste any links you have: official docs, a YouTube playlist, a
   GitHub repo, a paper. No links is fine; the name of the thing is enough.
5. Come back later. The folder holds the notes. Open the agent in that folder whenever you work
   on that topic.

## What a markdown vault is, and why agents like it

A vault is a folder of plain-text notes in Markdown, the `.md` format Obsidian and most note apps
use: `#` starts a heading, `[[note name]]` links to another note. Obsidian is one app for reading
such a folder; nothing here needs it open. Agents read and write these files well, and a tiny
keyword index (BM25, the scoring search engines used before AI) finds the right note in
milliseconds on your own machine with no cloud and no database. The idea this kit follows is Andrej
Karpathy's "LLM wiki": the agent does not only search your sources, it keeps compiling what it
learns into tidy, cross-linked notes with citations, so the folder gets smarter and each session
starts from what the last one learned.

## The kit

```
TUTORIAL.pdf        read first (its page source is in tutorial/)
research-topic/     research one topic into a folder, with a small swarm
vault-recall/       the foundation: index, prompt hook, recall skill, setup skill   (install first)
distill/            /distill turns what accumulated into notes with sources
living-research/    the system: spec, scripts, charters, measurement                (give to your agent)
living-brain/       the map, optional                                                (build last)
```

| Part | How it is installed |
|---|---|
| `vault-recall` | Open a terminal in `vault-recall/`, run `claude`, type **go**. The setup asks three questions and shows every change first. Ten minutes. |
| `research-topic`, `distill` | Copy each folder into your agent's skills folder (Claude Code: `~/.claude/skills/`). |
| `living-research` | Read `living-research/SKILL.md`, copy `living-research/scripts/` into `<vault>/99-Meta/scripts/`, paste the contract from `references/vault-claude-md.md` into the vault's CLAUDE.md, then have your agent build the rest in the order the skill lists. |
| `living-brain` | Follow its SKILL.md. |

One index serves everything. Nothing runs as a daemon. The only standing cost is the hook, about
350 tokens per prompt. The only scheduled jobs cost nothing: an index rebuild, a transcript backup,
a folder mirror.

## Into an existing vault

- Nothing of yours is moved, renamed, edited or deleted. The setup adds a hidden `.vault-recall/`
  folder, an empty `+Inbox/`, a `CLAUDE.md` only if none exists, and `99-Meta/` for scripts and logs.
- Private folders you list are never indexed and never shown to the agent.
- Prerequisites: Claude Code or another agent with prompt and stop hooks, Python 3.10+ with SQLite
  FTS5 (python.org builds include it), git for the vault. No pip installs.
- Undo: the last section of `vault-recall/vault-setup/SKILL.md`. Delete `99-Meta/scripts/` and the
  vault is as it was.

## What the kit never does

No vector database. No embeddings in the hook. No daemon. No approval queue over your notes. No
scheduled model spend. No edits to your existing notes. No secret answer keys. No per-tool-call logs.
