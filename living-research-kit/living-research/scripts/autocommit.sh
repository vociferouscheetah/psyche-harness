#!/usr/bin/env bash
# Nightly vault snapshot (macOS / Linux): rebuild the index, back up new transcripts, commit if dirty.
# Register once:  crontab -e  ->  30 3 * * * VAULT_PATH=/path/to/vault /path/to/autocommit.sh
set -u
VAULT="${VAULT_PATH:?set VAULT_PATH}"
INDEX="${VAULT_INDEX_SCRIPT:-$VAULT/.vault-recall/vault_index.py}"
TRANSCRIPTS="${CLAUDE_PROJECTS:-$HOME/.claude/projects}"
BACKUP="${TRANSCRIPT_BACKUP:-$HOME/.claude/transcript-backup/projects}"
cd "$VAULT" || exit 1

[ -f "$INDEX" ] && python3 "$INDEX" build >/dev/null 2>&1

if [ -d "$TRANSCRIPTS" ]; then
  mkdir -p "$BACKUP"
  rsync -a --update --include='*/' --include='*.jsonl' --exclude='*' "$TRANSCRIPTS/" "$BACKUP/" >/dev/null 2>&1
fi

git add -A >/dev/null 2>&1
if ! git diff --cached --quiet; then
  stamp="$(date '+%Y-%m-%d %H:%M')"
  git commit -q -m "vault: automatic snapshot $stamp"
  mkdir -p 99-Meta/logs
  echo "$stamp committed" >> 99-Meta/logs/autocommit.log
fi
