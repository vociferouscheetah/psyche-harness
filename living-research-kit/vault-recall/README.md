# Vault Recall Kit

Gives Claude Code a long-term memory built from your Obsidian vault, plus a set of skills.

- **Search:** a local keyword index over your notes. No server, no API, no cloud. It stays
  current on its own.
- **Auto-recall:** every prompt you send also searches the vault, and the most relevant notes
  are put in front of Claude before it answers.
- **Safe write-back:** Claude never edits your notes. New learnings land in a `+Inbox/` folder
  for you to keep or delete.
- **Private folders:** anything you list is never indexed and never shown to Claude.

## Setup (about 10 minutes)

You need [Claude Code](https://claude.com/claude-code) and Python 3.8+ (from python.org on Windows/macOS).

1. Unzip this folder anywhere.
2. Open a terminal **in this folder** and run `claude`.
3. Type **go**.

The agent asks you three things: where your vault is, which folders are private, and which skills
you want. It shows you every change to your Claude config before making it and backs up
anything it edits. When it's done, restart Claude Code.

## What's in here

```
vault-setup/        the setup skill your agent follows, plus the scripts and templates
  scripts/          vault_index.py (search), recall_hook.py (auto-recall), test_vault_recall.py
  templates/        vault CLAUDE.md, global CLAUDE.md snippet, the vault-recall skill
skills/             skills to install into ~/.claude/skills/ (the setup asks which ones)
```

## Living with it

- Ask about something you've written down. Claude should cite your notes without being told
  to look.
- Skim `+Inbox/` once a week. Move what's right into your vault and delete the rest.
- Undo is in the last step of `vault-setup/SKILL.md`.
