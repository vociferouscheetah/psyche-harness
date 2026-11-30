# Psyche off switch -- stop the keeper, then the daemon, in that order.
#
# Killing the daemon alone is not a stop: the keeper puts it back in two
# seconds, which is the whole point of the keeper. So this ends the keeper(s)
# first (which also frees the PsycheKeeper mutex), then whatever holds the port.
# Every live pane dies with the daemon -- it owns the ConPTY children -- so
# look at the cockpit before running this. To bounce after a server edit:
#
#   powershell -File launcher\psyche-stop.ps1
#   Start-ScheduledTask Psyche-Daemon      (or click the Psyche icon)
#
# PURE ASCII ON PURPOSE -- see psyche-lib.ps1.
$ErrorActionPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'psyche-lib.ps1')

$keepers = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
    Where-Object { $_.CommandLine -like '*psyche-daemon.ps1*' }
foreach ($k in $keepers) {
    Write-KeeperLog ("stop: ending keeper pid {0}" -f $k.ProcessId)
    Stop-Process -Id $k.ProcessId -Force
}
$wscripts = Get-CimInstance Win32_Process -Filter "Name = 'wscript.exe'" |
    Where-Object { $_.CommandLine -like '*psyche-daemon.vbs*' }
foreach ($w in $wscripts) { Stop-Process -Id $w.ProcessId -Force }

$listener = Get-NetTCPConnection -LocalPort $script:PsychePort -State Listen -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty OwningProcess
if ($listener) {
    Write-KeeperLog ("stop: ending daemon pid {0}" -f $listener)
    Stop-Process -Id $listener -Force
    Write-Output ("daemon pid {0} stopped" -f $listener)
} else {
    Write-Output ("no daemon on port {0}" -f $script:PsychePort)
}
Write-Output ("keepers stopped: {0}" -f @($keepers).Count)
