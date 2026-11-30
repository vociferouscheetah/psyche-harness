# psyche-lib.ps1 - the four facts every launcher script needs, in one place.
# Dot-sourced by psyche-daemon.ps1, psyche-launch.ps1 and psyche-stop.ps1.
#
# PURE ASCII ON PURPOSE. Windows PowerShell 5.1 decodes a .ps1 as ANSI, so one
# em dash in a string turns the whole file into a parse error.

$script:PsycheRoot = Split-Path -Parent $PSScriptRoot
# The daemon's port: serverPort from psyche.config.json, 8899 if it cannot be read.
$script:PsychePort = 8899
try {
    $cfg = Get-Content -Raw -Path (Join-Path $script:PsycheRoot 'psyche.config.json') | ConvertFrom-Json
    if ($cfg.serverPort) { $script:PsychePort = [int]$cfg.serverPort }
} catch {}
$script:KeeperLog = Join-Path $script:PsycheRoot 'server\psyche-keeper.log'

function Write-KeeperLog([string]$Message) {
    Add-Content -Path $script:KeeperLog -Value ("[{0}] {1}" -f (Get-Date).ToString('s'), $Message) -Encoding utf8
}

# Is a daemon answering on the port? A bound port is the whole test: the launcher
# reuses any live daemon, it never starts a second one.
function Test-PsychePort {
    try {
        $c = New-Object Net.Sockets.TcpClient
        $c.Connect('127.0.0.1', $script:PsychePort)
        $up = $c.Connected
        $c.Close()
        return $up
    } catch {
        return $false
    }
}

# The daemon serves app/dist from disk per request, so "is Psyche up to date"
# means exactly one thing: is app/dist older than anything it was built from.
# vite rewrites dist/index.html on every build, so its mtime IS the build time.
function Test-DistStale {
    $index = Join-Path $script:PsycheRoot 'app\dist\index.html'
    if (-not (Test-Path $index)) { return $true }
    $built = (Get-Item $index).LastWriteTimeUtc
    $inputs = @(
        (Join-Path $script:PsycheRoot 'app\src'),
        (Join-Path $script:PsycheRoot 'app\index.html'),
        (Join-Path $script:PsycheRoot 'assets')
    )
    foreach ($p in $inputs) {
        if (-not (Test-Path $p)) { continue }
        $newest = Get-ChildItem -Path $p -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
        if ($newest -and $newest.LastWriteTimeUtc -gt $built) { return $true }
    }
    return $false
}

# `pnpm --filter @psyche/app build` (tsc -b && vite build), hidden, ~11s.
# Blocks until done: whoever calls this is about to open a window and wants
# the build it opens to be the current one.
function Build-Dist {
    $pnpm = (Get-Command pnpm -ErrorAction SilentlyContinue).Source
    if (-not $pnpm) {
        # Where `npm i -g pnpm` puts it (PATH may be thinner under a logon
        # task than in an interactive shell).
        $candidate = Join-Path $env:APPDATA 'npm\pnpm.cmd'
        if (Test-Path $candidate) { $pnpm = $candidate }
    }
    if (-not $pnpm) {
        Write-KeeperLog 'app/dist is stale but pnpm is not on PATH -- serving the old build'
        return $false
    }
    Write-KeeperLog 'app/src is newer than app/dist -- building'
    $out = Join-Path $script:PsycheRoot 'server\psyche-build.log'
    $p = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', ('"' + $pnpm + '" --filter @psyche/app build'), '>', ('"' + $out + '"'), '2>&1') `
        -WorkingDirectory $script:PsycheRoot -WindowStyle Hidden -Wait -PassThru
    Write-KeeperLog ("build exit {0} (log: server\psyche-build.log)" -f $p.ExitCode)
    return ($p.ExitCode -eq 0)
}

# Start the keeper (which starts the daemon) if nothing holds the port, then
# wait for the port to bind. The keeper is started through its .vbs so it is
# hidden and mutex-guarded no matter who calls this.
function Start-PsycheDaemon([int]$WaitSeconds = 20) {
    if (Test-PsychePort) { return $true }
    $vbs = Join-Path $script:PsycheRoot 'launcher\psyche-daemon.vbs'
    Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + $vbs + '"') -WorkingDirectory $script:PsycheRoot -WindowStyle Hidden
    for ($i = 0; $i -lt ($WaitSeconds * 4); $i++) {
        Start-Sleep -Milliseconds 250
        if (Test-PsychePort) { return $true }
    }
    return (Test-PsychePort)
}
