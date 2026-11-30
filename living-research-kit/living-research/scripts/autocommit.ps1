# Nightly vault snapshot (Windows). Three free steps, in order:
#   1. rebuild the BM25 index so it is never more than a day behind the notes
#   2. back up new agent transcripts (one incremental copy; expired ones stay in the backup)
#   3. commit the vault if anything changed
# Register once as a scheduled task (run it from an elevated or normal PowerShell):
#   schtasks /Create /TN Vault-Nightly /SC DAILY /ST 03:30 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File <this file> -Vault <vault>"
# StartWhenAvailable is advisable (Task Scheduler GUI, Settings) so a sleeping laptop catches up on wake.
# Watch for the battery gate: by default Task Scheduler skips, not defers, a run while on battery.
# PURE ASCII ON PURPOSE.
param(
    [string]$Vault = $env:VAULT_PATH,
    [string]$IndexScript = "",
    [string]$Transcripts = "$env:USERPROFILE\.claude\projects",
    [string]$Backup = "$env:USERPROFILE\.claude\transcript-backup\projects"
)
$ErrorActionPreference = 'Continue'
if (-not $Vault) { throw "set VAULT_PATH or pass -Vault" }
if (-not $IndexScript) { $IndexScript = Join-Path $Vault '.vault-recall\vault_index.py' }
Set-Location $Vault

# 1. index (errors are non-fatal: the snapshot below still commits)
if (Test-Path $IndexScript) { & python $IndexScript build 2>$null | Out-Null }

# 2. transcripts: incremental, newer-only, never deletes from the backup
if (Test-Path $Transcripts) {
    New-Item -ItemType Directory -Force $Backup | Out-Null
    robocopy $Transcripts $Backup *.jsonl /S /XO /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
}

# 3. commit if dirty
git add -A | Out-Null
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm'
    git commit -q -m "vault: automatic snapshot $stamp" | Out-Null
    $log = Join-Path $Vault '99-Meta\logs\autocommit.log'
    New-Item -ItemType Directory -Force (Split-Path -Parent $log) | Out-Null
    Add-Content -Path $log -Encoding utf8 -Value "$stamp committed"
}
