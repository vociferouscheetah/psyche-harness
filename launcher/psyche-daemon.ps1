# Psyche keeper -- runs the daemon and puts it back when it dies.
#
# The daemon owns the ConPTY children and the fleet board, so when it exits
# every pane in the cockpit says "reconnecting" until it is back. The keeper
# sends its output to psyche-out.log / psyche-err.log and restarts it after an
# exit. The restart is NOT unconditional -- a daemon that cannot bind its port
# would otherwise spin forever, so five deaths inside a minute is taken as
# "this is broken, not unlucky" and the keeper stops with the reason on disk.
#
# ONE KEEPER, ONE DAEMON. Two starters race each other into EADDRINUSE, so the
# Psyche-Daemon logon task runs THIS file through psyche-daemon.vbs, a named
# mutex refuses a second keeper, and a port that is already held is watched
# rather than fought over.
#
# It also keeps the app current: app/dist is rebuilt before each daemon
# start whenever app/src is newer than it (psyche-lib.ps1).
#
# PURE ASCII ON PURPOSE -- see psyche-lib.ps1.

$ErrorActionPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'psyche-lib.ps1')
$root = $script:PsycheRoot

$mutex = New-Object System.Threading.Mutex($false, 'Local\PsycheKeeper')
if (-not $mutex.WaitOne(0)) {
    Write-KeeperLog 'another keeper holds the mutex -- exiting'
    exit 0
}

$node = if ($env:NVM_SYMLINK) { Join-Path $env:NVM_SYMLINK 'node.exe' } else { 'node' }
if (-not (Test-Path $node)) { $node = 'node' }

$recent = New-Object System.Collections.Generic.Queue[datetime]

while ($true) {
    # Someone else's daemon (a `pnpm dev`, say) holds the port.
    # Do not start a second one into EADDRINUSE; wait for the port to free and
    # then take over, so the keeper still stands behind whatever is running.
    if (Test-PsychePort) {
        Write-KeeperLog ("port {0} already held -- watching it instead of starting a second daemon" -f $script:PsychePort)
        while (Test-PsychePort) { Start-Sleep -Seconds 5 }
        Write-KeeperLog ("port {0} freed -- taking over" -f $script:PsychePort)
        continue
    }

    if (Test-DistStale) { [void](Build-Dist) }

    $started = Get-Date
    Write-KeeperLog 'starting daemon'

    $p = Start-Process -FilePath $node -ArgumentList 'server/src/index.js' `
        -WorkingDirectory $root -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $root 'server\psyche-out.log') `
        -RedirectStandardError (Join-Path $root 'server\psyche-err.log')

    if (-not $p) {
        Write-KeeperLog 'could not start node -- giving up'
        break
    }

    $p.WaitForExit()
    $lived = [int]((Get-Date) - $started).TotalSeconds
    Write-KeeperLog ("daemon exited code {0} after {1}s" -f $p.ExitCode, $lived)

    # A crash loop is a bug, not a blip. Five in a minute and the keeper stands
    # down rather than hammering the port and filling the disk with logs.
    $recent.Enqueue((Get-Date))
    while ($recent.Count -gt 0 -and ((Get-Date) - $recent.Peek()).TotalSeconds -gt 60) { [void]$recent.Dequeue() }
    if ($recent.Count -ge 5) {
        Write-KeeperLog 'five exits in a minute -- standing down. See psyche-crash.log.'
        break
    }

    Start-Sleep -Seconds 2
}
