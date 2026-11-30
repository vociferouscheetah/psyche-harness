---
name: vault-setup
description: Set up "vault recall" for an Obsidian vault in Claude Code — a local BM25 search index over the vault, an automatic hook that surfaces relevant notes on every prompt, a vault-recall skill, CLAUDE.md rules for reading and writing the vault safely — and install the bundled skills from this kit. Use when the user asks to set up vault recall, an LLM wiki, a second brain, or long-term memory for Claude from their Obsidian vault, or says "run the vault setup".
---

# vault-setup

You are installing a memory system for this user's Obsidian vault. When you finish:

1. **Search.** `vault_index.py` keeps a local SQLite FTS5 (BM25) index of every note. There is no
   server, no embeddings and no API calls, and the index rebuilds itself when notes change.
2. **Auto-recall.** A `UserPromptSubmit` hook passes each prompt through the index and adds up
   to 5 candidate notes to the agent's context before it answers.
3. **Protocol.** A `vault-recall` skill and a few `CLAUDE.md` lines tell every future session how
   to search, how much to read, and where it may write (only `+Inbox/`).
4. **Bundled skills.** The skills in `../skills/` are installed into `~/.claude/skills/`.

`KIT` below means the folder that contains this `vault-setup/` folder.

## Ground rules for this setup

- **Never move, rename, edit or delete the user's existing notes.** This setup only *adds*: a
  hidden `.vault-recall/` folder, an empty `+Inbox/` folder and (if absent) a `CLAUDE.md`.
- **Never overwrite a config file.** Read `~/.claude/settings.json` and `~/.claude/CLAUDE.md`
  first, back them up (`<file>.bak-vault-setup`), and *merge* into them.
- Show the user each change to `~/.claude/` before making it, and get a yes.
- Use only the Python standard library. Install nothing with pip.

## Step 0 — Ask, in one message

1. **Where is the vault?** Get the absolute path. Confirm it exists and contains `.md` files.
2. **Are any folders private?** These are never indexed and never surfaced (journals, health,
   finances, etc.). They go in `ignore.txt`.
3. **Which bundled skills should be installed?** List them from the table at the end and offer
   "all", "none" or a pick.

Defaults if the user says "just do it": the vault path is required, no private folders, and all
skills are installed.

## Step 1 — Check prerequisites

Find a Python 3.8+ that has FTS5. Try `python3`, then `python`, then `py -3` on Windows:

```
<python> -c "import sqlite3,sys; sqlite3.connect(':memory:').execute('create virtual table t using fts5(x)'); print(sys.executable)"
```

Record the **absolute interpreter path** it prints as `PYTHON`. Hooks run without your shell's
PATH tweaks, so the absolute path is safer. If no Python works:
- Windows/macOS: install from python.org (its SQLite includes FTS5).
- Linux: the distro python3 normally includes it.

## Step 2 — Install the scripts into the vault

```
<VAULT>/.vault-recall/vault_index.py     ← copy from KIT/vault-setup/scripts/
<VAULT>/.vault-recall/recall_hook.py     ← copy from KIT/vault-setup/scripts/
<VAULT>/.vault-recall/ignore.txt         ← one vault-relative folder per line (Step 0, Q2)
<VAULT>/+Inbox/                          ← create if missing (empty)
```

Obsidian hides dot-folders, so `.vault-recall/` stays out of the user's way and out of the index.

- If the vault is a git repo, add `.vault-recall/index.db*` to its `.gitignore`.
- If it syncs through iCloud, Dropbox or OneDrive, tell the user the index file (a few MB to tens
  of MB) will sync too. That is harmless, and it can be deleted at any time.

**Curated-folder bonus.** `TIER_BONUS` near the middle of `vault_index.py` ranks notes under
`Wiki/` 1.35× higher. If the user keeps their polished notes in a differently named folder
(`Notes/`, `Zettelkasten/`, `Areas/`), ask and change that prefix. If there is no such
folder, leave it as is.

## Step 3 — Prove it works

```
<PYTHON> KIT/vault-setup/scripts/test_vault_recall.py          # must print "ok"
<PYTHON> <VAULT>/.vault-recall/vault_index.py build
<PYTHON> <VAULT>/.vault-recall/vault_index.py stats
<PYTHON> <VAULT>/.vault-recall/vault_index.py query "<a topic the user has notes on>"
```

Ask the user for a topic they know they have written about, and confirm the right note comes back.

**Verify the private folders.** Grep the `stats` output and a query for a word that appears in
a private folder: no path under an ignored folder may appear. If one does, stop and fix
`ignore.txt` before going further.

## Step 4 — The vault's own CLAUDE.md

If `<VAULT>/CLAUDE.md` does not exist, write `templates/vault-CLAUDE.md` there, filling in
`{{VAULT_NAME}}` (the folder name) and `{{PYTHON}}`.

If it already exists, show the user the template's sections and append only what they approve.

## Step 5 — Global rules: `~/.claude/CLAUDE.md`

Fill `templates/global-CLAUDE-snippet.md` (`{{VAULT}}` = vault path with forward slashes,
`{{PYTHON}}`) and **append** it to `~/.claude/CLAUDE.md`. Create the file if it is missing.
This is what makes sessions in *other* projects remember the vault exists.

## Step 6 — The vault-recall skill

Copy `templates/vault-recall/SKILL.md` to `~/.claude/skills/vault-recall/SKILL.md`, filling in
`{{VAULT}}` and `{{PYTHON}}`.

## Step 7 — The auto-recall hook: `~/.claude/settings.json`

Back up the file, then merge this entry in. Keep every existing key and hook. If a
`UserPromptSubmit` array already exists, append to it.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command",
                     "command": "\"<PYTHON>\" \"<VAULT>/.vault-recall/recall_hook.py\"",
                     "timeout": 10 } ] }
    ]
  }
}
```

Use forward slashes in both paths, Windows included. Validate the result parses as JSON:
`<PYTHON> -c "import json; json.load(open(r'<settings path>'))"`.

Then test the hook exactly as Claude Code will call it:

```
echo '{"prompt":"what have I written about <their topic> and what did I decide?"}' | "<PYTHON>" "<VAULT>/.vault-recall/recall_hook.py"
```

- **Expected:** one line of JSON whose `additionalContext` lists notes.
- **Empty output:** the prompt had no words found in the vault. Try another topic.
- It must always exit 0.

## Step 8 — Install the bundled skills

For each chosen folder in `KIT/skills/`, copy it to `~/.claude/skills/<folder>/`.

If a skill of that name already exists there, ask before replacing it.

## Step 9 — Hand-off

Tell the user, briefly:
- **Restart Claude Code** so it loads the hook, the skills and the CLAUDE.md changes.
- **How to see it working:** ask any question about something in their vault. A block headed
  "Possibly-relevant notes from the vault" is added to the agent's context. They can ask the
  agent "what did the vault surface?" to see it.
- **Their side of the deal:** read `+Inbox/` now and then. Move what is right into the vault
  (and set `verified: true`), and delete what is wrong. The inbox is where sessions leave
  what they learned.
- **Undo:** delete `<VAULT>/.vault-recall/`, `~/.claude/skills/vault-recall/`, the hook entry in
  `settings.json`, and the appended CLAUDE.md section. The `.bak-vault-setup` copies have the
  originals.

## Growing it later (only when they ask)

- **Feed the vault.** A `Raw/` folder for captured sources (clippings, exported chats, meeting
  notes), treated as immutable, plus curated notes compiled from it into `Wiki/`. This is the
  "LLM wiki" pattern: raw sources → agent-compiled wiki → a schema file (the vault's CLAUDE.md)
  holding the rules.
- **Session harvest.** Claude Code deletes old transcripts (~30 days). A small script can copy
  the useful parts of `~/.claude/projects/*/*.jsonl` into `Raw/` before they expire.
- **Canaries.** About 10 questions whose answers live in the vault, asked to a fresh
  `claude -p` session from time to time to check that recall still works. Keep the answer key
  *outside* the vault, or it becomes the top search hit for its own questions.
- **Embeddings.** BM25 misses paraphrases (you ask "dense bread" and the note says "tight
  crumb"). Only add a vector index if that gap is actually hurting.

## Bundled skills

| Skill | What it does |
|---|---|
| `brainstorming`, `writing-plans`, `executing-plans`, `subagent-driven-development`, `dispatching-parallel-agents` | Superpowers: design-first workflow, written plans, executing them with subagents |
| `test-driven-development`, `systematic-debugging`, `verification-before-completion` | Superpowers: TDD, root-cause debugging, evidence before "done" |
| `requesting-code-review`, `receiving-code-review`, `finishing-a-development-branch`, `using-git-worktrees` | Superpowers: review and branch hygiene |
| `writing-skills`, `using-superpowers` | Superpowers: authoring and using skills |
| `ponytail`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`, `ponytail-gain`, `ponytail-help` | Ponytail: the simplest code that works; over-engineering reviews |
| `claude-code-project-tuning` | Audit your Claude Code setup against its own session history; turn repeat mistakes into hooks |
| `readability-pass` | Bring comments and docs in any codebase up to a standard without changing behavior |

The map skill, `living-brain`, sits at the kit's top level (`living-brain/`), not in `KIT/skills/`;
offer it separately and copy it into `~/.claude/skills/` the same way when the user wants the map.

Superpowers and Ponytail are third-party (MIT, license file in each folder). Both are also
published as Claude Code plugins; the plugin versions update themselves.
