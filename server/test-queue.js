/**
 * test-queue.js — the queue gate: Nocturne, and the fact that it is disarmed.
 *
 * This queue's promise is not "the jobs are good" — nothing here can assert that.
 * It is narrower, and every part of it is checkable:
 *
 *   1. FORMAT     the two readers of the job format — runner.ps1 and
 *                 routes/queue.js — return the SAME answer, field by field, for
 *                 every fixture job. One format, two implementations, no drift.
 *   2. REFUSAL    a job with no `terminal_condition` is refused by both, is never
 *                 due, and says exactly why. This is the rule the queue exists for.
 *   3. DRY RUN    -DryRun lists what would fire and touches nothing: the fixture
 *                 tree is byte-identical before and after, and `executed` is 0.
 *   4. SCHEDULE   the occurrence maths, the catch-up window, and idempotence —
 *                 a receipt on disk makes an occurrence not-due.
 *   5. DISARMED   a REAL run (no -DryRun) with `dcg` absent exits 3, executes
 *                 nothing, and leaves the tree untouched. No switch overrides it.
 *   6. API        /api/queue reports the same jobs, both prerequisites unmet, and
 *                 writes nothing — asserted by snapshot, not by inspection.
 *   7. PRESETS    all three shipped presets parse as valid jobs, carry a terminal
 *                 condition, and ship parked.
 *   8. ARM        every `Register-ScheduledTask` line in ARM.md is commented out,
 *                 and no `Psyche-Nocturne` task exists on this machine.
 *
 * The fixture queue is built in the OS temp directory. The real queue is read in
 * sections 7 and 8 and never written to, and no job is ever executed by this file.
 *
 *   pnpm test:queue
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJob, nextOccurrence } from './src/routes/queue.js';
import { run as execRun, which } from './src/exec.js';
import { gate, sleep } from './test-lib.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const realQueue = join(repoRoot, 'queue');
const RUNNER = join(realQueue, 'runner.ps1');
const PORT = Number(process.env.PSYCHE_TEST_PORT ?? 8971);

const { ok, bad, assert, eq, note, section, finish } = gate();

/* ------------------------------------------------------------- helpers ---- */

/** Run the REAL runner.ps1 against a fixture queue. Never without -DryRun unless asked. */
function runner(args, opts = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', RUNNER, ...args],
      { windowsHide: true, cwd: opts.cwd ?? repoRoot },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => resolvePromise({ code: null, stdout, stderr: String(e.message), json: null }));
    child.on('close', (code) => {
      let json = null;
      const line = stdout.split('\n').map((l) => l.trim()).find((l) => l.startsWith('{'));
      if (line) {
        try {
          json = JSON.parse(line);
        } catch {
          /* reported by the caller's assertion */
        }
      }
      resolvePromise({ code, stdout, stderr, json });
    });
  });
}

/** Every file under a directory as `relpath\tsize\tmtimeMs` — a tamper detector. */
async function snapshot(dir) {
  const out = [];
  async function walk(d) {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        out.push(`DIR  ${relative(dir, p)}`);
        await walk(p);
      } else {
        const info = await stat(p);
        out.push(`FILE ${relative(dir, p)}\t${info.size}\t${info.mtimeMs}`);
      }
    }
  }
  await walk(dir);
  return out.join('\n');
}

const byName = (list) => Object.fromEntries(list.map((j) => [j.name, j]));

/* ------------------------------------------------------------- fixture ---- */

const NOW_DUE = '2026-07-15T03:05:00'; // a Wednesday, five minutes after 03:00
const NOW_LATE = '2026-07-15T14:00:00';

const JOB_FILES = {
  'nightly.md': `---
name: nightly
schedule: daily 03:00
model: sonnet
project: fixture
max_turns: 12
timeout_minutes: 9
terminal_condition: >-
  Stop when the summary file exists and you have printed its path.
  Hard stop at 12 turns.
---

Summarise the fixture. This prompt is never executed by the gate.
`,
  'hourly-ping.md': `---
name: hourly-ping
schedule: hourly :05
model: haiku
cwd: __CWD__
terminal_condition: Stop after one sentence.
---

Say one sentence about nothing.
`,
  'no-stop.md': `---
name: no-stop
schedule: daily 04:00
model: sonnet
---

A job with no terminal condition. This must never be scheduled, ever.
`,
  'parked.md': `---
name: parked
schedule: daily 02:00
model: sonnet
enabled: false
terminal_condition: Stop immediately.
---

A parked job. Valid, but switched off.
`,
  'manual-thing.md': `---
name: manual-thing
schedule: manual
model: opus
project: relative
terminal_condition: Stop when asked.
---

Only ever run by hand.
`,
  'broken-schedule.md': `---
name: broken-schedule
schedule: fortnightly at teatime
model: sonnet
terminal_condition: Stop.
---

An unparseable schedule is a refusal, not a job that quietly never fires.
`,
  '_notes.md': `Not a job. The runner and the API both skip a leading underscore.
`,
};

async function buildFixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'psyche-queue-'));
  const queue = join(workspace, 'queue');
  await mkdir(join(queue, 'jobs'), { recursive: true });
  await mkdir(join(queue, 'runs'), { recursive: true });
  await mkdir(join(queue, 'presets'), { recursive: true });
  await mkdir(join(workspace, 'relative'));

  for (const [name, body] of Object.entries(JOB_FILES)) {
    await writeFile(join(queue, 'jobs', name), body.replace('__CWD__', workspace.replace(/\\/g, '/')), 'utf8');
  }

  await writeFile(
    join(workspace, 'psyche.config.json'),
    JSON.stringify(
      {
        vaults: [],
        projects: [
          { name: 'fixture', path: workspace.replace(/\\/g, '/') },
          { name: 'relative', path: './relative' },
        ],
        serverPort: 8899,
      },
      null,
      2,
    ),
    'utf8',
  );

  return { workspace, queue };
}

/* ---------------------------------------------------- 1/2/3. the readers -- */

async function testFormat(queue) {
  section('1. FORMAT — one job format, two readers');

  const dry = await runner(['-QueueDir', queue, '-DryRun', '-Json', '-Now', NOW_DUE]);
  if (!assert(dry.json !== null, 'runner.ps1 -DryRun -Json emits one JSON object', dry.stderr.slice(0, 300))) {
    return null;
  }
  eq(dry.code, 0, 'a clean dry run exits 0');
  eq(dry.json.counts.jobs, 6, 'six job files (the _underscore file is not a job)');
  // Armed is a fact about this machine (ARM.md step 1 installs dcg), so the runner must report it truly.
  const dcgHere = Boolean(which('dcg'));
  eq(dry.json.armed, dcgHere, `the runner reports itself ${dcgHere ? 'armed (dcg is on PATH)' : 'disarmed'}`);

  // The JS reader, on the same bytes.
  const jsJobs = [];
  for (const name of (await readdir(join(queue, 'jobs'))).filter((n) => n.endsWith('.md') && !n.startsWith('_'))) {
    jsJobs.push(readJob(name, await readFile(join(queue, 'jobs', name), 'utf8'), new Date(NOW_DUE)));
  }
  eq(jsJobs.length, 6, 'the JS reader sees the same six files');

  const ps = byName(dry.json.jobs);
  const js = byName(jsJobs);
  for (const name of Object.keys(ps)) {
    const a = ps[name];
    const b = js[name];
    if (!b) {
      bad(`both readers know ${name}`, 'missing from the JS reader');
      continue;
    }
    const same =
      a.schedule === b.schedule &&
      a.model === b.model &&
      a.valid === b.valid &&
      a.enabled === b.enabled &&
      a.maxTurns === b.maxTurns &&
      a.timeoutMinutes === b.timeoutMinutes &&
      a.terminalCondition === b.terminalCondition &&
      a.refusals.join(',') === b.refusals.join(',');
    assert(same, `${name}: both readers agree`, `ps=${JSON.stringify(a.refusals)} js=${JSON.stringify(b.refusals)}`);
  }

  // A relative project path resolves against the config file's folder, the rule config.js applies.
  const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();
  eq(
    norm(ps['manual-thing'].cwd),
    norm(join(dirname(queue), 'relative')),
    "a relative project path resolves against the config file, not the runner's cwd",
  );

  // The folded block really folds, and the parser does not eat the prompt.
  assert(
    ps.nightly.terminalCondition ===
      'Stop when the summary file exists and you have printed its path. Hard stop at 12 turns.',
    'a folded `>-` block joins its lines with single spaces',
    ps.nightly.terminalCondition,
  );
  assert(ps.nightly.promptChars > 20, 'the prompt body survives the frontmatter split', `${ps.nightly.promptChars} chars`);

  section('2. REFUSAL — no terminal condition, no job');
  eq(ps['no-stop'].valid, false, 'no-stop is refused by the runner');
  assert(
    ps['no-stop'].refusals.includes('missing-terminal_condition'),
    'the refusal names the missing terminal condition',
    ps['no-stop'].refusals.join(','),
  );
  eq(ps['no-stop'].due, false, 'a refused job is never due');
  eq(ps['no-stop'].reason, 'refused', 'and says so, rather than looking merely un-due');
  eq(js['no-stop'].valid, false, 'the API reader refuses it too');
  assert(
    ps['broken-schedule'].refusals.includes('bad-schedule'),
    'an unparseable schedule is a refusal, not a silent never-fires',
    ps['broken-schedule'].refusals.join(','),
  );
  eq(dry.json.counts.refused, 2, 'two of the six are refused');

  section('3. DRY RUN — lists, and touches nothing');
  const due = dry.json.jobs.filter((j) => j.due).map((j) => j.name).sort();
  assert(
    due.join(',') === 'hourly-ping,nightly',
    'the two due jobs are listed at 03:05',
    due.join(',') || '(none)',
  );
  eq(dry.json.counts.executed, 0, 'a dry run executes nothing');
  eq(ps.parked.reason, 'disabled', 'a parked job is parked, not refused');
  eq(ps.parked.due, false, 'and is not due');
  eq(ps['manual-thing'].reason, 'manual', 'a manual job never comes due on its own');

  const human = await runner(['-QueueDir', queue, '-DryRun', '-Now', NOW_DUE]);
  assert(
    dcgHere ? /\bARMED\s+dcg/.test(human.stdout) : /DISARMED/.test(human.stdout),
    `the human report says ${dcgHere ? 'ARMED' : 'DISARMED'}`,
  );
  assert(/DUE/.test(human.stdout) && /REFUS/.test(human.stdout), 'and marks both DUE and REFUSed rows');

  return dry.json;
}

/* ------------------------------------------------------------ 4. clocks --- */

async function testSchedule(queue) {
  section('4. SCHEDULE — occurrences, catch-up, idempotence');

  const late = await runner(['-QueueDir', queue, '-DryRun', '-Json', '-Now', NOW_LATE]);
  const ps = byName(late.json?.jobs ?? []);
  if (!assert(ps.nightly, 'a second dry run at 14:00 parses', late.stderr.slice(0, 200))) return;

  eq(ps.nightly.due, false, 'at 14:00 the 03:00 job is no longer due');
  assert(/^missed/.test(ps.nightly.reason), 'because the occurrence is outside catchup_hours', ps.nightly.reason);
  eq(ps['hourly-ping'].due, true, 'while the hourly job is due for the 13:05 occurrence');
  eq(ps['hourly-ping'].occurrence, '20260715-1305', 'and names that occurrence exactly');

  // Idempotence: a receipt on disk means the occurrence already ran.
  const dayDir = join(queue, 'runs', '2026-07-15');
  await mkdir(dayDir, { recursive: true });
  await writeFile(
    join(dayDir, 'nightly.20260715-0300.json'),
    JSON.stringify(
      {
        runner: 'fixture',
        job: 'nightly',
        occurrence: '20260715-0300',
        occurrenceAt: '2026-07-15T03:00:00',
        startedAt: '2026-07-15T03:00:01',
        finishedAt: '2026-07-15T03:04:11',
        durationMs: 250000,
        status: 'ok',
        exitCode: 0,
        model: 'sonnet',
        numTurns: 7,
        costUsd: 0.42,
      },
      null,
      2,
    ),
    'utf8',
  );

  const again = await runner(['-QueueDir', queue, '-DryRun', '-Json', '-Now', NOW_DUE]);
  const ps2 = byName(again.json?.jobs ?? []);
  eq(ps2.nightly.due, false, 'with a receipt on disk the 03:00 occurrence is not due again');
  eq(ps2.nightly.reason, 'already-ran', 'and the reason is the receipt, not the clock');
  eq(ps2['hourly-ping'].due, true, 'the other job is unaffected');

  // The JS `nextOccurrence` is forward-looking and agrees about kind.
  const n = nextOccurrence('daily 03:00', new Date('2026-07-15T03:05:00'));
  eq(n.kind, 'daily', 'nextOccurrence classifies a daily schedule');
  assert(
    n.next instanceof Date && n.next.getDate() === 16 && n.next.getHours() === 3,
    'and points at tomorrow 03:00, not today',
    n.next?.toISOString(),
  );
  eq(nextOccurrence('manual').kind, 'manual', 'a manual schedule has no next occurrence');
  eq(nextOccurrence('fortnightly at teatime').kind, 'invalid', 'garbage is invalid, not silently daily');
  const w = nextOccurrence('weekly Sun 04:00', new Date('2026-07-15T03:05:00'));
  eq(w.next?.getDay(), 0, 'a weekly Sun schedule lands on a Sunday');

  const unknown = await runner(['-QueueDir', queue, '-DryRun', '-Json', '-Job', 'does-not-exist']);
  eq(unknown.code, 1, 'an unknown -Job name is a usage error, not an empty success');
}

/* ---------------------------------------------------------- 5. the gate --- */

async function testDisarmed(queue) {
  section('5. DISARMED — the arm gate has no override');

  const dcg = which('dcg');
  if (dcg) {
    note('dcg IS installed on this machine', dcg);
    note('skipping the live refusal probe — running the runner for real would execute jobs.');
    note('When you arm this machine, replace this probe with one against a fixture guard.');
    ok('arm-gate probe skipped safely (dcg present)');
    return;
  }

  const before = await snapshot(queue);
  const real = await runner(['-QueueDir', queue, '-Json', '-Now', NOW_DUE]); // NOT a dry run
  const after = await snapshot(queue);

  eq(real.code, 3, 'a real run with dcg absent exits 3');
  eq(real.json?.blocked, true, 'and reports itself blocked');
  eq(real.json?.armed, false, 'armed is false');
  eq(real.json?.counts.executed, 0, 'nothing was executed');
  assert(before === after, 'and the queue tree is byte-identical afterwards', `${before.split('\n').length} entries`);

  // -Force is not an override. Neither is -Job.
  const forced = await runner(['-QueueDir', queue, '-Json', '-Job', 'nightly', '-Force', '-Now', NOW_DUE]);
  const afterForce = await snapshot(queue);
  eq(forced.code, 3, '-Force does not bypass the gate');
  eq(forced.json?.counts.executed, 0, 'and still executes nothing');
  assert(before === afterForce, 'the tree is still untouched after -Force', `${before.split('\n').length} entries`);
}

/* ------------------------------------------------------------- 6. route --- */

function startServer(queue) {
  const child = spawn(process.execPath, [join(repoRoot, 'server', 'src', 'index.js')], {
    env: { ...process.env, PSYCHE_PORT: String(PORT), PSYCHE_QUEUE_DIR: queue },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return child;
}

async function getJSON(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers: { accept: 'application/json' } });
  return { status: res.status, body: await res.json() };
}

async function testRoute(queue) {
  section('6. API — /api/queue reads, and only reads');

  const server = startServer(queue);
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i += 1) {
      await sleep(150);
      try {
        const h = await getJSON('/api/health');
        up = h.body?.ok === true;
      } catch {
        /* still booting */
      }
    }
    if (!assert(up, 'the daemon boots with PSYCHE_QUEUE_DIR pointed at the fixture')) return;

    const before = await snapshot(queue);
    const { status, body } = await getJSON('/api/queue');
    const after = await snapshot(queue);

    eq(status, 200, '/api/queue returns 200');
    eq(body.ok, true, 'ok:true');
    eq(body.exists, true, 'it found the fixture queue');
    eq(body.counts.jobs, 6, 'six jobs');
    eq(body.counts.refused, 2, 'two refused');
    eq(body.counts.valid, 4, 'four valid');
    assert(before === after, 'and the route wrote nothing at all', `${before.split('\n').length} entries unchanged`);

    const jobs = byName(body.jobs);
    assert(
      jobs['no-stop'].refusals.includes('missing-terminal_condition'),
      'the refusal reaches the payload',
      jobs['no-stop'].refusals.join(','),
    );
    assert(!('_notes' in jobs), 'the underscore file is not served as a job');
    eq(jobs.parked.enabled, false, 'a parked job is reported parked, not hidden');

    // The prerequisites are facts about this machine; a user who follows ARM.md meets them on purpose.
    const dcgHere = Boolean(which('dcg'));
    const taskHere = (await execRun('schtasks.exe', ['/query', '/TN', 'Psyche-Nocturne', '/FO', 'LIST'], { timeout: 5000 })).code === 0;
    eq(body.prerequisites.length, 2, 'two arming prerequisites are reported');
    eq(body.prerequisites[0].id, 'dcg', 'the first is dcg');
    eq(body.prerequisites[0].met, dcgHere, 'reported met exactly when dcg is on PATH');
    eq(body.prerequisites[1].id, 'task', 'the second is the scheduled task');
    eq(body.prerequisites[1].met, taskHere, 'reported met exactly when the task is registered');
    eq(body.armed, dcgHere && taskHere, 'armed only when both are met');
    eq(body.arming.task.name, 'Psyche-Nocturne', 'named consistently with ARM.md');

    eq(body.runs.length, 1, 'the fixture receipt is listed as a run');
    eq(body.runs[0].job, 'nightly', 'by job name');
    eq(body.runs[0].status, 'ok', 'with its status');
    eq(body.runs[0].occurrence, '20260715-0300', 'and its occurrence id');

    // No write route exists. Claiming one by POSTing must not work.
    const post = await fetch(`http://127.0.0.1:${PORT}/api/queue`, { method: 'POST' });
    assert(post.status === 404 || post.status === 405, 'there is no POST /api/queue', `got ${post.status}`);

    const cached = await getJSON('/api/queue');
    eq(cached.body.cached, true, 'a second read inside the TTL is served from cache');
  } finally {
    server.kill();
    await sleep(200);
  }
}

/* ----------------------------------------------------------- 7. presets --- */

async function testPresets() {
  section('7. PRESETS — three templates, none of them scheduled');

  const dir = join(realQueue, 'presets');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  eq(files.length, 3, 'three presets ship');

  const wanted = { 'doctrine-distill.md': 'opus', 'overnight-review.md': 'sonnet', 'research-fanout.md': 'sonnet' };
  for (const [file, model] of Object.entries(wanted)) {
    if (!assert(files.includes(file), `${file} exists`)) continue;
    const job = readJob(file, await readFile(join(dir, file), 'utf8'));
    assert(job.valid, `${file} parses as a valid job`, job.refusals.join(','));
    eq(job.model, model, `${file} runs on ${model}`);
    assert(job.terminalCondition.length > 40, `${file} carries a real terminal condition`, `${job.terminalCondition.length} chars`);
    eq(job.enabled, false, `${file} ships parked — copying it into jobs/ does not arm anything`);
    assert(job.promptChars > 400, `${file} has a substantial prompt body`, `${job.promptChars} chars`);
  }

  // A preset is not a job: the runner cannot see one. The repo ships no job; a job file git does not
  // track is the user's own, so only the tracked contents of queue/jobs/ are checked.
  const tracked = await execRun('git', ['ls-files', '--', 'queue/jobs'], { cwd: repoRoot, timeout: 5000 });
  if (tracked.code !== 0) {
    note('queue/jobs/ shipped contents', 'skipped — not a git checkout');
  } else {
    const shipped = tracked.stdout.split(/\r?\n/).filter((f) => f.endsWith('.md') && !basename(f).startsWith('_'));
    eq(shipped.length, 0, 'and the repo ships no job in queue/jobs/ — nothing is scheduled by it');
  }
}

/* --------------------------------------------------------------- 8. arm --- */

async function testArm() {
  section('8. ARM — the checklist is inert');

  const armText = await readFile(join(realQueue, 'ARM.md'), 'utf8');
  const lines = armText.split(/\r?\n/);
  const regLines = lines.filter((l) => l.includes('Register-ScheduledTask'));
  assert(regLines.length > 0, 'ARM.md contains the registration command', `${regLines.length} line(s)`);
  const live = regLines.filter((l) => !l.trim().startsWith('#'));
  eq(live.length, 0, 'and every one of those lines is commented out');

  assert(/dcg/.test(armText), 'step 1 names dcg');
  assert(/canary/i.test(armText), 'step 2 is the canary verification');
  assert(/bypassPermissions/.test(armText), 'and probes the permission mode unattended jobs actually use');

  // Registering the task is the user's own last step (ARM.md); the repo never does it.
  const q = await execRun('schtasks.exe', ['/query', '/TN', 'Psyche-Nocturne', '/FO', 'LIST'], { timeout: 5000 });
  if (q.code === 0) note('Psyche-Nocturne is registered on this machine', 'armed by you, per ARM.md');
  else ok('no Psyche-Nocturne task is registered on this machine', `schtasks exit ${q.code}`);

  // PowerShell 5.1 reads .ps1 as ANSI: one smart quote makes the runner a parse error.
  const runnerText = await readFile(RUNNER, 'utf8');
  const nonAscii = runnerText.match(/[^\x00-\x7F]/g) ?? [];
  eq(nonAscii.length, 0, 'runner.ps1 is pure ASCII (PS 5.1 would mis-decode anything else)');
  assert(/There is no override switch/i.test(runnerText), 'and says so where the gate lives');
}

/* ---------------------------------------------------------------- main ---- */

async function main() {
  console.log('\n\x1b[1m  psyche queue gate — Nocturne\x1b[0m');
  console.log(`  runner  ${RUNNER}`);

  const { workspace, queue } = await buildFixture();
  console.log(`  fixture ${queue}\n`);

  try {
    await testFormat(queue);
    await testSchedule(queue);
    await testDisarmed(queue);
    await testRoute(queue);
    await testPresets();
    await testArm();
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => {});
  }

  finish('queue gate green — the queue parses, refuses, and stays disarmed.');
}

void main();
