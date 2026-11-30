#requires -version 5.1
<#
.SYNOPSIS
  Nocturne -- the unattended queue runner.

.DESCRIPTION
  Reads queue/jobs/*.md, decides which jobs are due, and executes each due job as one
  `claude -p --model <model>` call. Results land in queue/runs/<date>/. The spec for a
  job file is queue/JOBS.md; the arming checklist is queue/ARM.md.

  THREE RULES THIS FILE ENFORCES, IN THIS ORDER:

  1. DISARMED UNTIL dcg. Nothing is executed unless `dcg` (the destructive-command
     guard) resolves on PATH. There is no override switch and -Force is not one.
     -DryRun always works, armed or not.
  2. NO TERMINAL CONDITION, NO JOB. A job file without a non-empty
     `terminal_condition` is refused at parse time, before scheduling is even
     considered -- and the condition is appended to the prompt, so it reaches the
     agent rather than merely reassuring the author.
  3. ONE RECEIPT PER OCCURRENCE. Firing is idempotent: a job whose occurrence
     already has a receipt in queue/runs/ is not due. Delete the receipt to re-run.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -DryRun -Json
#>
[CmdletBinding()]
param(
    # The queue directory. Defaults to the folder this script lives in.
    [string]$QueueDir,

    # List what would fire and stop. Executes nothing, writes nothing.
    [switch]$DryRun,

    # Restrict to one job by name.
    [string]$Job,

    # Ignore the schedule for the selected job(s). Does NOT bypass the arm gate.
    [switch]$Force,

    # Emit one JSON object instead of the human report.
    [switch]$Json,

    # Pretend it is this instant: "yyyy-MM-ddTHH:mm:ss". For the gate and for rehearsal.
    [string]$Now,

    # psyche.config.json, for resolving `project:` to a path.
    [string]$Config
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$RUNNER_VERSION = '1.0.0'

# ----------------------------------------------------------------- paths ----

if (-not $QueueDir -or $QueueDir -eq '') {
    $QueueDir = Split-Path -Parent $PSCommandPath
}
$QueueDir = (Resolve-Path -LiteralPath $QueueDir).Path
$RepoRoot = Split-Path -Parent $QueueDir
$JobsDir = Join-Path $QueueDir 'jobs'
$RunsDir = Join-Path $QueueDir 'runs'
$PresetsDir = Join-Path $QueueDir 'presets'

if (-not $Config -or $Config -eq '') {
    $Config = Join-Path $RepoRoot 'psyche.config.json'
}

if ($Now -and $Now -ne '') {
    $parsed = [datetime]::MinValue
    # [string[]] is not decoration: without the cast PowerShell binds the single-format
    # overload, flattens the array into one string, and every -Now fails to parse.
    [string[]]$formats = @('yyyy-MM-ddTHH:mm:ss', 'yyyy-MM-dd HH:mm:ss', 'yyyy-MM-ddTHH:mm', 'yyyy-MM-dd HH:mm')
    $okParse = [datetime]::TryParseExact(
        $Now, $formats, [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::None, [ref]$parsed)
    if (-not $okParse) {
        Write-Error "-Now must look like 2026-08-03T03:05:00 (got '$Now')"
        exit 1
    }
    $NowTime = $parsed
} else {
    $NowTime = Get-Date
}

# ------------------------------------------------------------ frontmatter ----

function Remove-InlineComment {
    param([string]$Value)
    if ($Value -match '^\s*["'']') { return $Value }
    $idx = $Value.IndexOf(' #')
    if ($idx -ge 0) { return $Value.Substring(0, $idx) }
    return $Value
}

function Remove-Quotes {
    param([string]$Value)
    $v = $Value.Trim()
    if ($v.Length -ge 2) {
        $first = $v.Substring(0, 1)
        $last = $v.Substring($v.Length - 1, 1)
        if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
            return $v.Substring(1, $v.Length - 2)
        }
    }
    return $v
}

<#
  The closed frontmatter shape from JOBS.md sec 1 -- scalars, folded/literal blocks, and
  dash lists. Deliberately not a YAML parser: a job file that needs YAML is a job file
  nobody can read at 3am.
#>
function ConvertFrom-Frontmatter {
    param([string[]]$Lines)

    $map = @{}
    $i = 0
    while ($i -lt $Lines.Count) {
        $line = $Lines[$i]
        if ($line -match '^\s*(#.*)?$') { $i++; continue }

        $m = [regex]::Match($line, '^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$')
        if (-not $m.Success) { $i++; continue }

        $key = $m.Groups[1].Value
        $val = $m.Groups[2].Value.Trim()

        # folded (>) or literal (|) block
        if ($val -match '^[>|][-+]?$') {
            $block = New-Object System.Collections.ArrayList
            $i++
            while ($i -lt $Lines.Count) {
                $next = $Lines[$i]
                if ($next.Trim() -eq '') { [void]$block.Add(''); $i++; continue }
                if ($next -notmatch '^\s') { break }
                [void]$block.Add($next.Trim())
                $i++
            }
            while ($block.Count -gt 0 -and $block[$block.Count - 1] -eq '') {
                $block.RemoveAt($block.Count - 1)
            }
            if ($val.StartsWith('>')) { $map[$key] = (($block -join ' ') -replace '\s+', ' ').Trim() }
            else { $map[$key] = ($block -join "`n").Trim() }
            continue
        }

        # list
        if ($val -eq '') {
            $items = New-Object System.Collections.ArrayList
            $j = $i + 1
            while ($j -lt $Lines.Count -and $Lines[$j] -match '^\s*-\s+(.*)$') {
                [void]$items.Add((Remove-Quotes (Remove-InlineComment $Matches[1])))
                $j++
            }
            if ($items.Count -gt 0) { $map[$key] = @($items.ToArray()); $i = $j; continue }
            $map[$key] = ''
            $i++
            continue
        }

        $map[$key] = Remove-Quotes (Remove-InlineComment $val)
        $i++
    }
    return $map
}

function Split-JobFile {
    param([string]$Path)

    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    if ($null -eq $raw) { $raw = '' }
    $text = ($raw -replace "`r`n", "`n").TrimStart([char]0xFEFF)
    if (-not $text.StartsWith('---')) {
        return [pscustomobject]@{ Front = @{}; Body = ''; Fenced = $false }
    }

    $lines = $text.Split("`n")
    $end = -1
    for ($i = 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i].Trim() -eq '---') { $end = $i; break }
    }
    if ($end -lt 0) {
        return [pscustomobject]@{ Front = @{}; Body = ''; Fenced = $false }
    }

    $frontLines = @()
    if ($end -gt 1) { $frontLines = $lines[1..($end - 1)] }
    $body = ''
    if ($end + 1 -lt $lines.Count) { $body = ($lines[($end + 1)..($lines.Count - 1)] -join "`n").Trim() }

    return [pscustomobject]@{
        Front  = (ConvertFrom-Frontmatter -Lines $frontLines)
        Body   = $body
        Fenced = $true
    }
}

function Get-Field {
    param($Map, [string]$Key, $Default = $null)
    if ($Map.ContainsKey($Key)) {
        $v = $Map[$Key]
        if ($v -is [string] -and $v.Trim() -eq '') { return $Default }
        return $v
    }
    return $Default
}

function Get-BoolField {
    param($Map, [string]$Key, [bool]$Default)
    $v = Get-Field $Map $Key $null
    if ($null -eq $v) { return $Default }
    $s = ([string]$v).Trim().ToLowerInvariant()
    if ($s -eq 'false' -or $s -eq 'no' -or $s -eq 'off' -or $s -eq '0') { return $false }
    if ($s -eq 'true' -or $s -eq 'yes' -or $s -eq 'on' -or $s -eq '1') { return $true }
    return $Default
}

function Get-IntField {
    param($Map, [string]$Key, [int]$Default)
    $v = Get-Field $Map $Key $null
    if ($null -eq $v) { return $Default }
    $n = 0
    if ([int]::TryParse(([string]$v).Trim(), [ref]$n)) { return $n }
    return $Default
}

# --------------------------------------------------------------- schedule ----

$DAY_NAMES = @{
    'sun' = 0; 'mon' = 1; 'tue' = 2; 'wed' = 3; 'thu' = 4; 'fri' = 5; 'sat' = 6
}

<#
  The most recent occurrence at or before $At, or $null for a manual job.
  Returns @{ Kind; At; Error }.
#>
function Get-Occurrence {
    param([string]$Schedule, [datetime]$At)

    $s = ''
    if ($Schedule) { $s = $Schedule.Trim().ToLowerInvariant() }

    if ($s -eq '' -or $s -eq 'manual' -or $s -eq 'never' -or $s -eq 'on-demand') {
        return [pscustomobject]@{ Kind = 'manual'; At = $null; Error = $null }
    }

    if ($s -match '^hourly(\s+:?(\d{1,2}))?$') {
        $minute = 0
        if ($Matches[2]) { $minute = [int]$Matches[2] }
        if ($minute -gt 59) { return [pscustomobject]@{ Kind = 'hourly'; At = $null; Error = "minute out of range: $minute" } }
        $occ = [datetime]::new($At.Year, $At.Month, $At.Day, $At.Hour, $minute, 0)
        if ($occ -gt $At) { $occ = $occ.AddHours(-1) }
        return [pscustomobject]@{ Kind = 'hourly'; At = $occ; Error = $null }
    }

    if ($s -match '^daily\s+(\d{1,2}):(\d{2})$') {
        $h = [int]$Matches[1]; $m = [int]$Matches[2]
        if ($h -gt 23 -or $m -gt 59) { return [pscustomobject]@{ Kind = 'daily'; At = $null; Error = "time out of range: $s" } }
        $occ = [datetime]::new($At.Year, $At.Month, $At.Day, $h, $m, 0)
        if ($occ -gt $At) { $occ = $occ.AddDays(-1) }
        return [pscustomobject]@{ Kind = 'daily'; At = $occ; Error = $null }
    }

    if ($s -match '^weekdays\s+(\d{1,2}):(\d{2})$') {
        $h = [int]$Matches[1]; $m = [int]$Matches[2]
        if ($h -gt 23 -or $m -gt 59) { return [pscustomobject]@{ Kind = 'weekdays'; At = $null; Error = "time out of range: $s" } }
        $occ = [datetime]::new($At.Year, $At.Month, $At.Day, $h, $m, 0)
        if ($occ -gt $At) { $occ = $occ.AddDays(-1) }
        for ($k = 0; $k -lt 7; $k++) {
            $dow = [int]$occ.DayOfWeek
            if ($dow -ge 1 -and $dow -le 5) { break }
            $occ = $occ.AddDays(-1)
        }
        return [pscustomobject]@{ Kind = 'weekdays'; At = $occ; Error = $null }
    }

    if ($s -match '^weekly\s+([a-z]{3})[a-z]*\s+(\d{1,2}):(\d{2})$') {
        $dayKey = $Matches[1]
        $h = [int]$Matches[2]; $m = [int]$Matches[3]
        if (-not $DAY_NAMES.ContainsKey($dayKey)) { return [pscustomobject]@{ Kind = 'weekly'; At = $null; Error = "unknown day: $dayKey" } }
        if ($h -gt 23 -or $m -gt 59) { return [pscustomobject]@{ Kind = 'weekly'; At = $null; Error = "time out of range: $s" } }
        $want = $DAY_NAMES[$dayKey]
        $occ = [datetime]::new($At.Year, $At.Month, $At.Day, $h, $m, 0)
        if ($occ -gt $At) { $occ = $occ.AddDays(-1) }
        for ($k = 0; $k -lt 7; $k++) {
            if ([int]$occ.DayOfWeek -eq $want) { break }
            $occ = $occ.AddDays(-1)
        }
        return [pscustomobject]@{ Kind = 'weekly'; At = $occ; Error = $null }
    }

    return [pscustomobject]@{ Kind = 'invalid'; At = $null; Error = "unparseable schedule: '$Schedule'" }
}

function Get-OccurrenceId {
    param([datetime]$At)
    return $At.ToString('yyyyMMdd-HHmm')
}

function Get-RunPaths {
    param([string]$Name, [datetime]$At)
    $day = Join-Path $RunsDir $At.ToString('yyyy-MM-dd')
    $stem = "$Name.$(Get-OccurrenceId $At)"
    return [pscustomobject]@{
        Day     = $day
        Stem    = $stem
        Receipt = Join-Path $day "$stem.json"
        Out     = Join-Path $day "$stem.out.md"
        Raw     = Join-Path $day "$stem.raw.json"
        Err     = Join-Path $day "$stem.err.txt"
        Log     = Join-Path $day 'runner.log'
    }
}

# ------------------------------------------------------------- arm gate ----

<#
  The gate. `dcg` on PATH is the whole test -- a guard that is not installed cannot
  guard anything, and an unattended agent behind no guard is the one thing this
  queue must never be. No parameter reaches this function on purpose.
#>
function Test-Armed {
    $cmd = $null
    try { $cmd = Get-Command 'dcg' -ErrorAction SilentlyContinue } catch { $cmd = $null }

    $path = $null
    if ($cmd) {
        if ($cmd.PSObject.Properties.Name -contains 'Source' -and $cmd.Source) { $path = $cmd.Source }
        else { $path = $cmd.Name }
    }

    return [pscustomobject]@{
        Armed = [bool]$cmd
        Dcg   = [pscustomobject]@{
            installed = [bool]$cmd
            path      = $path
            probe     = 'Get-Command dcg'
        }
    }
}

# --------------------------------------------------------------- projects ----

function Get-ProjectMap {
    $map = @{}
    if (-not (Test-Path -LiteralPath $Config)) { return $map }
    try {
        $cfg = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        return $map
    }
    # A relative path resolves against the config file's folder, as server/src/config.js does.
    $base = Split-Path -Parent (Resolve-Path -LiteralPath $Config).Path
    if ($cfg -and $cfg.PSObject.Properties.Name -contains 'projects' -and $cfg.projects) {
        foreach ($p in $cfg.projects) {
            if (-not $p.name) { continue }
            $path = [string]$p.path
            if ($path -ne '' -and -not [IO.Path]::IsPathRooted($path)) {
                $path = [IO.Path]::GetFullPath((Join-Path $base $path))
            }
            $map[[string]$p.name] = $path
        }
    }
    return $map
}

$ProjectMap = Get-ProjectMap

# ------------------------------------------------------------------ jobs ----

function Read-JobFile {
    param([string]$Path)

    $file = Split-Path -Leaf $Path
    $stem = [IO.Path]::GetFileNameWithoutExtension($file)
    $refusals = New-Object System.Collections.ArrayList
    $warnings = New-Object System.Collections.ArrayList

    $doc = Split-JobFile -Path $Path
    if (-not $doc.Fenced) { [void]$refusals.Add('missing-frontmatter') }
    $front = $doc.Front

    $name = [string](Get-Field $front 'name' '')
    if ($name -eq '') { [void]$refusals.Add('missing-name'); $name = $stem }
    elseif ($name -notmatch '^[A-Za-z0-9._-]+$') { [void]$refusals.Add('bad-name') }

    $schedule = [string](Get-Field $front 'schedule' '')
    if ($schedule -eq '') { [void]$refusals.Add('missing-schedule') }

    $model = [string](Get-Field $front 'model' '')
    if ($model -eq '') { [void]$refusals.Add('missing-model') }

    # Rule 2. This is the refusal the queue exists for.
    $terminal = [string](Get-Field $front 'terminal_condition' '')
    if ($terminal.Trim() -eq '') { [void]$refusals.Add('missing-terminal_condition') }

    if ($doc.Body.Trim() -eq '') { [void]$refusals.Add('empty-prompt') }
    if ($doc.Body.Length -gt 24000) { [void]$refusals.Add('prompt-too-long') }

    $occ = Get-Occurrence -Schedule $schedule -At $NowTime
    if ($occ.Error) { [void]$refusals.Add('bad-schedule') }

    # cwd
    $cwd = [string](Get-Field $front 'cwd' '')
    $project = [string](Get-Field $front 'project' '')
    if ($cwd -eq '' -and $project -ne '') {
        if ($ProjectMap.ContainsKey($project)) { $cwd = $ProjectMap[$project] }
        else { [void]$refusals.Add('unknown-project') }
    }
    if ($cwd -eq '') { $cwd = $RepoRoot }
    if ($cwd -ne '' -and -not (Test-Path -LiteralPath $cwd)) { [void]$refusals.Add('missing-cwd') }

    $enabled = Get-BoolField $front 'enabled' $true
    $maxTurns = Get-IntField $front 'max_turns' 30
    $timeoutMinutes = Get-IntField $front 'timeout_minutes' 30
    $catchupHours = Get-IntField $front 'catchup_hours' 6
    $permission = [string](Get-Field $front 'permission_mode' '')
    $mcpConfig = [string](Get-Field $front 'mcp_config' '')
    $alwaysLoad = @(Get-Field $front 'always_load' @())
    $allowedTools = @(Get-Field $front 'allowed_tools' @())
    $appendSystem = [string](Get-Field $front 'append_system_prompt' '')

    if ($permission -eq 'bypassPermissions') {
        [void]$warnings.Add("$name asks for bypassPermissions -- only defensible behind dcg")
    }

    # due-ness
    $valid = ($refusals.Count -eq 0)
    $due = $false
    $reason = ''
    $occAt = $occ.At
    $ageHours = $null
    $receipt = $null

    if (-not $valid) {
        $reason = 'refused'
    } elseif (-not $enabled) {
        $reason = 'disabled'
    } elseif ($null -eq $occAt) {
        $reason = 'manual'
    } else {
        $paths = Get-RunPaths -Name $name -At $occAt
        $receipt = $paths.Receipt
        $ageHours = [math]::Round(($NowTime - $occAt).TotalHours, 2)
        if (Test-Path -LiteralPath $paths.Receipt) { $reason = 'already-ran' }
        elseif ($ageHours -gt $catchupHours) { $reason = "missed ($($ageHours)h > $($catchupHours)h catchup)" }
        else { $due = $true; $reason = 'due' }
    }

    # -Force selects a job regardless of schedule. It does NOT bypass the arm gate,
    # and it does not resurrect a refused job -- a refusal is not a scheduling opinion.
    $forced = $false
    if ($Force -and $valid -and $Job -ne '' -and $Job -eq $name) {
        $forced = $true
        $due = $true
        $reason = 'forced'
        if ($null -eq $occAt) { $occAt = $NowTime }
    }

    return [pscustomobject]@{
        name              = $name
        file              = $file
        path              = $Path
        schedule          = $schedule
        scheduleKind      = $occ.Kind
        model             = $model
        terminalCondition = $terminal
        prompt            = $doc.Body
        enabled           = $enabled
        project           = $project
        cwd               = $cwd
        maxTurns          = $maxTurns
        timeoutMinutes    = $timeoutMinutes
        catchupHours      = $catchupHours
        permissionMode    = $permission
        mcpConfig         = $mcpConfig
        alwaysLoad        = @($alwaysLoad)
        allowedTools      = @($allowedTools)
        appendSystem      = $appendSystem
        valid             = $valid
        refusals          = @($refusals.ToArray())
        warnings          = @($warnings.ToArray())
        occurrence        = $occAt
        occurrenceId      = $(if ($occAt) { Get-OccurrenceId $occAt } else { $null })
        ageHours          = $ageHours
        receipt           = $receipt
        due               = $due
        forced            = $forced
        reason            = $reason
    }
}

function Get-Jobs {
    $out = New-Object System.Collections.ArrayList
    if (-not (Test-Path -LiteralPath $JobsDir)) { return @() }
    $files = Get-ChildItem -LiteralPath $JobsDir -Filter '*.md' -File | Sort-Object Name
    foreach ($f in $files) {
        if ($f.Name -like '_*') { continue }   # _scratch.md is a note, not a job
        [void]$out.Add((Read-JobFile -Path $f.FullName))
    }
    return @($out.ToArray())
}

# ------------------------------------------------------------- execution ----

function Get-QuotedArg {
    param([string]$Arg)
    if ($null -eq $Arg) { $Arg = '' }
    if ($Arg -eq '') { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }

    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $slashes = 0
    foreach ($ch in $Arg.ToCharArray()) {
        if ($ch -eq '\') { $slashes++; continue }
        if ($ch -eq '"') {
            [void]$sb.Append('\' * ($slashes * 2 + 1))
            [void]$sb.Append('"')
            $slashes = 0
            continue
        }
        if ($slashes -gt 0) { [void]$sb.Append('\' * $slashes); $slashes = 0 }
        [void]$sb.Append($ch)
    }
    if ($slashes -gt 0) { [void]$sb.Append('\' * ($slashes * 2)) }
    [void]$sb.Append('"')
    return $sb.ToString()
}

<#
  The terminal condition is appended to the prompt, not merely validated. An agent
  that was never told when to stop cannot stop.
#>
function Get-ComposedPrompt {
    param($JobRec)
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine($JobRec.prompt)
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('---')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('TERMINAL CONDITION -- stop as soon as this is true, and state in your final')
    [void]$sb.AppendLine('message that it was met (or why it was not):')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine($JobRec.terminalCondition)
    [void]$sb.AppendLine()
    [void]$sb.AppendLine("Hard ceilings: $($JobRec.maxTurns) turns, $($JobRec.timeoutMinutes) minutes wall clock.")
    [void]$sb.AppendLine('This is an unattended run -- nobody is at the keyboard. Do not ask questions;')
    [void]$sb.AppendLine('record the ambiguity in your output and continue or stop.')
    return $sb.ToString()
}

function Get-JobArgv {
    param($JobRec, [string]$Prompt)
    $argv = New-Object System.Collections.ArrayList
    [void]$argv.Add('-p')
    [void]$argv.Add($Prompt)
    [void]$argv.Add('--model')
    [void]$argv.Add($JobRec.model)
    [void]$argv.Add('--output-format')
    [void]$argv.Add('json')
    if ($JobRec.maxTurns -gt 0) {
        [void]$argv.Add('--max-turns')
        [void]$argv.Add([string]$JobRec.maxTurns)
    }
    if ($JobRec.permissionMode -ne '') {
        [void]$argv.Add('--permission-mode')
        [void]$argv.Add($JobRec.permissionMode)
    }
    if ($JobRec.allowedTools.Count -gt 0) {
        [void]$argv.Add('--allowedTools')
        [void]$argv.Add(($JobRec.allowedTools -join ','))
    }
    if ($JobRec.appendSystem -ne '') {
        [void]$argv.Add('--append-system-prompt')
        [void]$argv.Add($JobRec.appendSystem)
    }
    # MCP jobs: see JOBS.md sec 6. Schemas are deferred (ENABLE_TOOL_SEARCH=1, set in
    # Invoke-Job), so anything the job must be able to call in turn one is named here.
    if ($JobRec.mcpConfig -ne '') {
        [void]$argv.Add('--mcp-config')
        [void]$argv.Add($JobRec.mcpConfig)
        if ($JobRec.alwaysLoad.Count -gt 0) {
            [void]$argv.Add('--allowedTools')
            [void]$argv.Add(($JobRec.alwaysLoad -join ','))
        }
    }
    return @($argv.ToArray())
}

function Get-ElidedArgv {
    param([string[]]$Argv, [string]$Prompt)
    $out = @()
    foreach ($a in $Argv) {
        if ($a -eq $Prompt) { $out += "<prompt: $($Prompt.Length) chars>" }
        else { $out += $a }
    }
    return $out
}

function Resolve-ClaudeExe {
    $cmd = $null
    try { $cmd = Get-Command 'claude' -ErrorAction SilentlyContinue } catch { $cmd = $null }
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    # The installer drops a bare shim beside claude.exe; prefer the real image.
    $local = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
    if (Test-Path -LiteralPath $local) { return $local }
    return $null
}

function Write-RunLog {
    param([string]$LogPath, [string]$Message)
    $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-ddTHH:mm:ss'), $Message
    Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8
}

function Invoke-Job {
    param($JobRec)

    $paths = Get-RunPaths -Name $JobRec.name -At $JobRec.occurrence
    if (-not (Test-Path -LiteralPath $paths.Day)) {
        New-Item -ItemType Directory -Path $paths.Day -Force | Out-Null
    }

    $prompt = Get-ComposedPrompt -JobRec $JobRec
    $argv = Get-JobArgv -JobRec $JobRec -Prompt $prompt
    $elided = Get-ElidedArgv -Argv $argv -Prompt $prompt

    $exe = Resolve-ClaudeExe
    if (-not $exe) {
        Write-RunLog $paths.Log "$($JobRec.name) ABORT claude not found on PATH"
        return [pscustomobject]@{ status = 'aborted'; error = 'claude not found on PATH'; receipt = $null }
    }

    $argString = (($argv | ForEach-Object { Get-QuotedArg $_ }) -join ' ')
    $started = Get-Date
    Write-RunLog $paths.Log "$($JobRec.name) START occurrence=$($JobRec.occurrenceId) model=$($JobRec.model) cwd=$($JobRec.cwd)"

    $status = 'ok'
    $exitCode = $null
    $spawnError = $null
    $prevToolSearch = $env:ENABLE_TOOL_SEARCH
    if ($JobRec.mcpConfig -ne '') { $env:ENABLE_TOOL_SEARCH = '1' }

    try {
        $proc = Start-Process -FilePath $exe -ArgumentList $argString `
            -WorkingDirectory $JobRec.cwd -NoNewWindow -PassThru `
            -RedirectStandardOutput $paths.Raw -RedirectStandardError $paths.Err
        $timeoutMs = [int]([math]::Max(1, $JobRec.timeoutMinutes) * 60 * 1000)
        if (-not $proc.WaitForExit($timeoutMs)) {
            try { $proc.Kill() } catch { }
            $status = 'timeout'
        }
        try { $exitCode = $proc.ExitCode } catch { $exitCode = $null }
    } catch {
        $status = 'aborted'
        $spawnError = $_.Exception.Message
    } finally {
        $env:ENABLE_TOOL_SEARCH = $prevToolSearch
    }

    $finished = Get-Date
    if ($status -eq 'ok' -and $exitCode -ne 0) { $status = 'failed' }

    # Unwrap `--output-format json` into a readable final message beside the raw payload.
    $sessionId = $null; $costUsd = $null; $numTurns = $null; $isError = $null
    if (Test-Path -LiteralPath $paths.Raw) {
        try {
            $rawText = Get-Content -LiteralPath $paths.Raw -Raw -Encoding UTF8
            if ($rawText -and $rawText.Trim() -ne '') {
                $payload = $rawText | ConvertFrom-Json
                $names = $payload.PSObject.Properties.Name
                if ($names -contains 'result') { Set-Content -LiteralPath $paths.Out -Value ([string]$payload.result) -Encoding UTF8 }
                if ($names -contains 'session_id') { $sessionId = [string]$payload.session_id }
                if ($names -contains 'total_cost_usd') { $costUsd = $payload.total_cost_usd }
                if ($names -contains 'num_turns') { $numTurns = $payload.num_turns }
                if ($names -contains 'is_error') { $isError = [bool]$payload.is_error }
            }
        } catch {
            # A non-JSON payload is data, not an exception: the raw file is still on disk.
        }
    }
    if ($isError -eq $true -and $status -eq 'ok') { $status = 'failed' }
    if ((Test-Path -LiteralPath $paths.Err) -and (Get-Item -LiteralPath $paths.Err).Length -eq 0) {
        Remove-Item -LiteralPath $paths.Err -Force -ErrorAction SilentlyContinue
    }

    $receipt = [ordered]@{
        runner            = $RUNNER_VERSION
        job               = $JobRec.name
        file              = $JobRec.file
        occurrence        = $JobRec.occurrenceId
        occurrenceAt      = $JobRec.occurrence.ToString('s')
        schedule          = $JobRec.schedule
        forced            = $JobRec.forced
        model             = $JobRec.model
        cwd               = $JobRec.cwd
        startedAt         = $started.ToString('s')
        finishedAt        = $finished.ToString('s')
        durationMs        = [int]($finished - $started).TotalMilliseconds
        status            = $status
        exitCode          = $exitCode
        error             = $spawnError
        sessionId         = $sessionId
        costUsd           = $costUsd
        numTurns          = $numTurns
        maxTurns          = $JobRec.maxTurns
        timeoutMinutes    = $JobRec.timeoutMinutes
        terminalCondition = $JobRec.terminalCondition
        argv              = @($elided)
        out               = $paths.Out
        raw               = $paths.Raw
    }
    $receipt | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $paths.Receipt -Encoding UTF8
    Write-RunLog $paths.Log "$($JobRec.name) $($status.ToUpperInvariant()) exit=$exitCode ms=$($receipt.durationMs)"

    return [pscustomobject]@{ status = $status; error = $spawnError; receipt = $paths.Receipt; exitCode = $exitCode }
}

# ------------------------------------------------------------------ main ----

# @() at the call site, not inside the function: PowerShell unrolls an empty array on
# return, so `return @()` hands back $null and every .Count after it is a strict-mode error.
$jobs = @(Get-Jobs)
if ($Job -and $Job -ne '') {
    $jobs = @($jobs | Where-Object { $_.name -eq $Job -or $_.file -eq $Job })
    if ($jobs.Count -eq 0) {
        if ($Json) { @{ ok = $false; error = "no job named '$Job'" } | ConvertTo-Json -Compress }
        else { Write-Host "no job named '$Job' in $JobsDir" }
        exit 1
    }
}

$arm = Test-Armed
$due = @($jobs | Where-Object { $_.due })
$refused = @($jobs | Where-Object { -not $_.valid })

$executed = New-Object System.Collections.ArrayList
$blocked = $false

if (-not $DryRun) {
    if (-not $arm.Armed) {
        # Rule 1. Not a warning, not a prompt -- a refusal, and there is no flag that changes it.
        $blocked = $true
    } else {
        foreach ($j in $due) {
            $result = Invoke-Job -JobRec $j
            [void]$executed.Add([pscustomobject]@{
                    name     = $j.name
                    status   = $result.status
                    exitCode = $result.exitCode
                    receipt  = $result.receipt
                    error    = $result.error
                })
        }
    }
}

$report = [ordered]@{
    ok            = $true
    runner        = $RUNNER_VERSION
    queueDir      = $QueueDir
    jobsDir       = $JobsDir
    runsDir       = $RunsDir
    presetsDir    = $PresetsDir
    now           = $NowTime.ToString('s')
    dryRun        = [bool]$DryRun
    armed         = $arm.Armed
    arming        = $arm.Dcg
    blocked       = $blocked
    counts        = [ordered]@{
        jobs     = $jobs.Count
        due      = $due.Count
        refused  = $refused.Count
        executed = $executed.Count
    }
    jobs          = @($jobs | ForEach-Object {
            [ordered]@{
                name              = $_.name
                file              = $_.file
                schedule          = $_.schedule
                scheduleKind      = $_.scheduleKind
                model             = $_.model
                enabled           = $_.enabled
                valid             = $_.valid
                refusals          = @($_.refusals)
                due               = $_.due
                reason            = $_.reason
                occurrence        = $_.occurrenceId
                cwd               = $_.cwd
                maxTurns          = $_.maxTurns
                timeoutMinutes    = $_.timeoutMinutes
                terminalCondition = $_.terminalCondition
                promptChars       = $_.prompt.Length
            }
        })
    executed      = @($executed.ToArray())
    warnings      = @($jobs | ForEach-Object { $_.warnings } | Where-Object { $_ })
}

if ($Json) {
    $report | ConvertTo-Json -Depth 8 -Compress
} else {
    $mode = 'RUN'
    if ($DryRun) { $mode = 'DRY RUN' }
    Write-Host ''
    Write-Host "  NOCTURNE $RUNNER_VERSION  $mode  $($NowTime.ToString('s'))"
    if ($arm.Armed) { Write-Host "  ARMED    dcg $($arm.Dcg.path)" }
    else { Write-Host "  DISARMED dcg is not installed -- nothing will be executed (see ARM.md)" }
    Write-Host "  queue    $JobsDir"
    Write-Host ''
    foreach ($j in $jobs) {
        $flag = '  .  '
        if ($j.due) { $flag = ' DUE ' }
        if (-not $j.valid) { $flag = 'REFUS' }
        Write-Host ("  [{0}] {1,-24} {2,-16} {3,-8} {4}" -f $flag, $j.name, $j.schedule, $j.model, $j.reason)
        if (-not $j.valid) {
            Write-Host ("          refusals: {0}" -f ($j.refusals -join ', '))
        }
    }
    Write-Host ''
    Write-Host ("  {0} job(s), {1} due, {2} refused, {3} executed" -f $jobs.Count, $due.Count, $refused.Count, $executed.Count)
    foreach ($e in $executed) {
        Write-Host ("    {0}  {1}  exit={2}" -f $e.status.ToUpperInvariant(), $e.name, $e.exitCode)
    }
    if ($blocked) {
        Write-Host ''
        Write-Host "  BLOCKED -- $($due.Count) job(s) were due and none ran. Install dcg first (ARM.md)."
    }
    Write-Host ''
}

if ($blocked) { exit 3 }
$failedRuns = @($executed | Where-Object { $_.status -ne 'ok' })
if ($failedRuns.Count -gt 0) { exit 2 }
exit 0
