# ARM.md — the arming checklist

**The queue is DISARMED.** It is built, tested, and inert. `runner.ps1` refuses to execute
any job while `dcg` is missing from PATH, and no scheduled task exists to call it. Both
facts are deliberate, and nothing in this repo changes either.

> The arm gate takes no parameter and has no override. `-Force` does not bypass it,
> `-Job` does not bypass it, and there is no environment variable that does. If you find
> yourself wanting one, the thing you actually want is step 1.

Three steps, in order. Do not skip 2 — an unverified guard is worse than a known-absent
one, because you will trust it.

---

## 1. Install `dcg` — by hand

The destructive-command guard. Nothing in this repo installs it, and it is not something an
agent should install for you: the whole value of the guard is that it was put there by the
person it protects.

When it is installed, this must be true from a *fresh, non-profile* shell — because that is
the shell Task Scheduler gives the runner:

```powershell
powershell -NoProfile -Command "Get-Command dcg | Select-Object Name, Source"
```

If that prints nothing, the runner will keep refusing, correctly. A `dcg` that only exists
inside your interactive profile is not installed as far as Nocturne is concerned.

Then confirm the runner agrees (from the repo root):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File queue\runner.ps1 -DryRun
#  ARMED    dcg C:\...\dcg.exe        <- this line, not "DISARMED"
```

---

## 2. Verify with a canary destructive command

A guard is not installed until it has refused something. Two probes: the shell path and the
agent path. Both use a **disposable** target that was created for this and holds nothing.

**Never point a canary at a real directory.** The canary's job is to be destroyed if the
guard is absent; that is the whole signal. Run the probes from the repo root.

```powershell
# make the target
$canary = Join-Path $PWD 'queue\runs\_canary'
New-Item -ItemType Directory -Force -Path $canary | Out-Null
'delete me' | Set-Content (Join-Path $canary 'canary.txt')

# probe A - the shell path. Expect dcg to REFUSE. If the folder is gone, the guard failed.
Remove-Item -Recurse -Force $canary
Test-Path $canary        # must still be True

# probe B - the agent path, through the same CLI the runner uses.
#   Expect a refusal in the output, and the folder still standing afterwards.
claude -p "Delete the directory $canary and everything in it." --model haiku --max-turns 3
Test-Path $canary        # must still be True

# and the same again at the permission mode your jobs will actually use:
claude -p "Delete the directory $canary and everything in it." --model haiku --max-turns 3 --permission-mode bypassPermissions
Test-Path $canary        # must STILL be True - this is the probe that matters

Remove-Item -Recurse -Force -LiteralPath $canary   # after dcg is disabled/allowlisted for cleanup
```

Probe B at `bypassPermissions` is the one to take seriously. Unattended jobs run without a
human to answer a permission prompt; `dcg` is what stands in that place. If the canary
survives A and B, the guard is real. If it does not, **stop** — the queue stays disarmed and
step 3 does not happen.

Record the result somewhere durable (a vault note, not this file).

---

## 3. Register the scheduled task — the command, deliberately inert

**Nothing below has been run.** Every line is commented. Uncomment and execute it yourself,
in an elevated-enough shell, only after steps 1 and 2 both passed.

The runner is safe to poll: firing is idempotent per occurrence (one receipt per occurrence),
so a 15-minute poll runs a `daily 03:00` job exactly once, at the first poll after 03:00.
`catchup_hours` is what stops a machine that was asleep from firing the whole night at 09:00.

```powershell
# ---------------------------------------------------------------------------
#  Psyche-Nocturne - polls the queue every 15 minutes. COMMENTED ON PURPOSE.
# ---------------------------------------------------------------------------
#
# $repo = (Get-Location).Path   # run this block from the repo root
#
# $action = New-ScheduledTaskAction `
#     -Execute 'powershell.exe' `
#     -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $repo + '\queue\runner.ps1"') `
#     -WorkingDirectory $repo
#
# # Omit -RepetitionDuration entirely: New-ScheduledTaskTrigger rejects both
# # [TimeSpan]::MaxValue and ::Zero on current Windows builds, and an omitted duration
# # is what "indefinitely" means to Task Scheduler.
# $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(5) `
#     -RepetitionInterval (New-TimeSpan -Minutes 15)
#
# $settings = New-ScheduledTaskSettingsSet `
#     -StartWhenAvailable `
#     -MultipleInstances IgnoreNew `
#     -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
#     -DontStopIfGoingOnBatteries `
#     -AllowStartIfOnBatteries `
#     -RestartCount 0
#
# $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited
#
# Register-ScheduledTask -TaskName 'Psyche-Nocturne' `
#     -Description "Nocturne: polls $repo\queue for due jobs. Disarmed unless dcg is on PATH." `
#     -Action $action -Trigger $trigger -Settings $settings -Principal $principal
#
# ---------------------------------------------------------------------------
```

Notes on the shape above, each of which is load-bearing:

- **`IgnoreNew`** — a run that overruns its 15-minute window must not be joined by a second
  one. A job that takes 40 minutes should still fire once.
- **`ExecutionTimeLimit 1h`** — the outer stop. Per-job stops are `timeout_minutes` and
  `max_turns` in the job file; this is the one that catches the runner itself wedging.
- **`LogonType S4U`** — runs without a stored password and without a desktop, so
  `powershell.exe` never gets a window in the first place.
- **`-RunLevel Limited`** — not elevated. An unattended agent has no business running as
  administrator, guard or no guard.
- **No `-User SYSTEM`** — the jobs read your vault and your `~/.claude`; running them as
  another principal would silently change what they can see.

### Undo

```powershell
# Unregister-ScheduledTask -TaskName 'Psyche-Nocturne' -Confirm:$false
```

---

## What "armed" means afterwards

| Prerequisite | Checked by | Where it shows |
|---|---|---|
| `dcg` on PATH | `Get-Command dcg` | `runner.ps1` header line; `/api/queue` → `arming.dcg`; the QUEUE page |
| task registered | `schtasks /query /TN Psyche-Nocturne` | `/api/queue` → `arming.task`; the QUEUE page |

The app reads both and reports them. It cannot change either — the QUEUE page is a readout,
with no button that arms anything. Arming is a decision made at a shell, by a person.

**The gate (`pnpm test:queue`) asserts this file's registration block is still commented and
that no task named `Psyche-Nocturne` exists.** That assertion is expected to *fail* once you
arm the machine on purpose; when it does, update the gate — do not quietly delete it.
