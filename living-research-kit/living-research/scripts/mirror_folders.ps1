# Mirror approved research folders into the vault's Raw/ without ever overwriting.
# Reads mirror_folders.txt next to this script: one `<source folder>|<vault-relative target>` per line.
# Rules: Raw/ is immutable, so a file already present is never overwritten (delete the Raw copy by
# hand if you want a fresh capture); prose only (.md, .markdown, .txt); relative paths preserved.
# Generated junk never enters: Doxygen HTML, metadata dumps, virtual environments, node_modules.
#   powershell -File mirror_folders.ps1 -Vault <vault> -DryRun
#   powershell -File mirror_folders.ps1 -Vault <vault>
# Add it to the nightly task after autocommit.ps1, or run it from /distill.
# PURE ASCII ON PURPOSE.
param([string]$Vault = $env:VAULT_PATH, [switch]$DryRun)
$ErrorActionPreference = 'Stop'
if (-not $Vault) { throw "set VAULT_PATH or pass -Vault" }
$list = Join-Path $PSScriptRoot 'mirror_folders.txt'
if (-not (Test-Path $list)) { throw "missing $list" }
$exts = @('.md', '.markdown', '.txt')
$skip = @('\.venv\', '\node_modules\', '\__pycache__\', '\.git\', '\html\', '\_cache\')
$captured = 0; $skipped = 0
foreach ($line in Get-Content $list) {
    $line = $line.Trim()
    if (-not $line -or $line.StartsWith('#')) { continue }
    $parts = $line.Split('|', 2)
    if ($parts.Count -ne 2) { continue }
    $from = $parts[0].Trim(); $to = $parts[1].Trim()
    if (-not (Test-Path $from)) { Write-Output "missing source, skipped: $from"; continue }
    $dest = Join-Path $Vault $to
    Get-ChildItem -Path $from -Recurse -File | Where-Object { $exts -contains $_.Extension.ToLower() } | ForEach-Object {
        $full = $_.FullName
        foreach ($s in $skip) { if ($full -like "*$s*") { return } }
        $rel = $full.Substring($from.Length).TrimStart('\')
        $target = Join-Path $dest $rel
        if (Test-Path $target) { $skipped++; return }
        if ($DryRun) {
            Write-Output ("would capture  {0}  ->  {1}" -f $rel, (Join-Path $to $rel))
        } else {
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
            Copy-Item -Path $full -Destination $target
        }
        $captured++
    }
}
Write-Output ("{0}: {1} file(s), {2} already in Raw/" -f $(if ($DryRun) { 'dry run' } else { 'captured' }), $captured, $skipped)
