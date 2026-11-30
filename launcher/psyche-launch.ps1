# Psyche doorway -- ensure the daemon, then open the app window.
# Invoked hidden via psyche.vbs (no console flash). Safe to run repeatedly.
# PURE ASCII ON PURPOSE -- see psyche-lib.ps1.
$ErrorActionPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'psyche-lib.ps1')
$root = $script:PsycheRoot

# 1. The build the window is about to show must be the current one. The keeper
#    rebuilds a stale app/dist before every daemon start; this catches the other
#    case -- the daemon is up, and a session edited app/src without building.
if (Test-DistStale) { [void](Build-Dist) }

# 2. Daemon up? Started through the keeper (psyche-daemon.vbs), never directly:
#    the daemon holds the terminals, and the keeper restarts it when it dies
#    and writes down why.
[void](Start-PsycheDaemon 20)

# 3. Open as an app window (chromeless) -- falls back to default browser.
$chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($chrome) {
    # Dedicated pristine profile: no extension (a dark-mode one, say) can repaint
    # the app, and the window gets its own taskbar identity. Gitignored dir.
    #
    # The frame around the app: Chrome custom-draws app-window titlebars, so
    # neither DWM caption colors nor the page's theme-color ever reach it (judge
    # it by pixel, not by an API's S_OK). Only an INSTALLED web app's frame
    # follows the manifest's theme_color, so prefer the installed door; fall back
    # to --app until Psyche has been installed once in this profile (open the
    # app's URL in a profile tab -> menu -> Install Psyche).
    $url = "http://127.0.0.1:$($script:PsychePort)"
    $door = "--app=$url"
    # Psyche's installed web-app id, stable (Chrome derives it from the manifest
    # "id" at http://127.0.0.1:8899, so it names that origin only). Do NOT "pick
    # the first directory" under Manifest Resources: the profile also carries
    # Chrome's preinstalled default apps.
    $appId = 'lilaijcfieegcjmfhpjnhgngofhmhbad'
    if ($script:PsychePort -eq 8899 -and (Test-Path (Join-Path $root ".chrome-profile\Default\Web Applications\Manifest Resources\$appId"))) {
        $door = "--app-id=$appId"
    }
    Start-Process -FilePath $chrome -ArgumentList @(
        $door,
        ('--user-data-dir="' + (Join-Path $root '.chrome-profile') + '"'),
        '--no-first-run', '--no-default-browser-check'
    )
} else {
    Start-Process "http://127.0.0.1:$($script:PsychePort)"
}
