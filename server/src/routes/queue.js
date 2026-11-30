/**
 * GET /api/queue — Nocturne, read-only.
 *
 * The queue lives on disk at `queue/` in this repo: `jobs/*.md` are the job files,
 * `presets/*.md` are templates that are deliberately NOT scheduled, and `runs/<date>/`
 * holds one receipt per occurrence that actually executed. `queue/runner.ps1` is the
 * only thing that executes anything; this route reads what it left behind.
 *
 * Three properties this handler must keep:
 *
 *   1. IT NEVER WRITES. Not a lock file, not a cache file, not a `runs/` directory it
 *      would be convenient to create. The page is a readout; the runner owns the state.
 *   2. IT NEVER SCHEDULES. `armed` is computed from two facts about the machine —
 *      `dcg` on PATH and a registered task — and there is no route that changes either.
 *      Arming happens at a shell, by a person, per queue/ARM.md.
 *   3. DUE-NESS IS THE RUNNER'S ANSWER, NOT OURS. This file computes the *next*
 *      occurrence of a schedule for the page's benefit and stops there. Reimplementing
 *      the receipt/catch-up logic here would give two answers to one question.
 *
 * The frontmatter parser below mirrors the one in runner.ps1 — same closed shape from
 * JOBS.md §1, same refusal list. They are two readers of one format; if you change the
 * format, change both, and the gate compares their answers field by field.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { repoRoot } from '../config.js';
import { run, which } from '../exec.js';

/** `PSYCHE_QUEUE_DIR` points at a fixture queue so the gate never reads the real one. */
export function queueDir() {
  return process.env.PSYCHE_QUEUE_DIR
    ? resolve(process.env.PSYCHE_QUEUE_DIR)
    : resolve(repoRoot, 'queue');
}

/** The task ARM.md would register. Named here so the page and the checklist agree. */
export const TASK_NAME = 'Psyche-Nocturne';

const CACHE_TTL_MS = 3000;
const ARM_TTL_MS = 10000;
let cache = { at: 0, payload: null, dir: null };
let armCache = { at: 0, value: null };

/* ------------------------------------------------------------ frontmatter -- */

function stripInlineComment(value) {
  if (/^\s*["']/.test(value)) return value;
  const i = value.indexOf(' #');
  return i >= 0 ? value.slice(0, i) : value;
}

function unquote(value) {
  const v = value.trim();
  if (v.length >= 2) {
    const a = v[0];
    const b = v[v.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) return v.slice(1, -1);
  }
  return v;
}

/** Scalars, folded (`>`) / literal (`|`) blocks, and dash lists. Not YAML, on purpose. */
export function parseFrontmatter(lines) {
  const map = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*(#.*)?$/.test(line)) {
      i += 1;
      continue;
    }
    const m = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!m) {
      i += 1;
      continue;
    }
    const key = m[1];
    const val = m[2].trim();

    if (/^[>|][-+]?$/.test(val)) {
      const block = [];
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === '') {
          block.push('');
          i += 1;
          continue;
        }
        if (!/^\s/.test(next)) break;
        block.push(next.trim());
        i += 1;
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      map[key] = val.startsWith('>')
        ? block.join(' ').replace(/\s+/g, ' ').trim()
        : block.join('\n').trim();
      continue;
    }

    if (val === '') {
      const items = [];
      let j = i + 1;
      let listMatch;
      while (j < lines.length && (listMatch = /^\s*-\s+(.*)$/.exec(lines[j]))) {
        items.push(unquote(stripInlineComment(listMatch[1])));
        j += 1;
      }
      if (items.length) {
        map[key] = items;
        i = j;
        continue;
      }
      map[key] = '';
      i += 1;
      continue;
    }

    map[key] = unquote(stripInlineComment(val));
    i += 1;
  }
  return map;
}

export function splitJobFile(text) {
  const norm = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, '\n');
  if (!norm.startsWith('---')) return { front: {}, body: '', fenced: false };
  const lines = norm.split('\n');
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return { front: {}, body: '', fenced: false };
  return {
    front: parseFrontmatter(lines.slice(1, end)),
    body: lines.slice(end + 1).join('\n').trim(),
    fenced: true,
  };
}

/* --------------------------------------------------------------- schedule -- */

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/**
 * `{kind, next}` — the NEXT occurrence strictly after `from`, for display only.
 * A manual job has no next; an unparseable schedule reports kind `invalid`.
 */
export function nextOccurrence(schedule, from = new Date()) {
  const s = String(schedule || '').trim().toLowerCase();
  if (!s || s === 'manual' || s === 'never' || s === 'on-demand') return { kind: 'manual', next: null };

  const at = (d, h, mi) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi, 0, 0);

  let m = /^hourly(\s+:?(\d{1,2}))?$/.exec(s);
  if (m) {
    const minute = m[2] ? Number(m[2]) : 0;
    if (minute > 59) return { kind: 'hourly', next: null, error: 'minute out of range' };
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), minute, 0, 0);
    if (d <= from) d.setHours(d.getHours() + 1);
    return { kind: 'hourly', next: d };
  }

  m = /^daily\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h > 23 || mi > 59) return { kind: 'daily', next: null, error: 'time out of range' };
    const d = at(from, h, mi);
    if (d <= from) d.setDate(d.getDate() + 1);
    return { kind: 'daily', next: d };
  }

  m = /^weekdays\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const [h, mi] = [Number(m[1]), Number(m[2])];
    if (h > 23 || mi > 59) return { kind: 'weekdays', next: null, error: 'time out of range' };
    const d = at(from, h, mi);
    if (d <= from) d.setDate(d.getDate() + 1);
    for (let k = 0; k < 7 && (d.getDay() === 0 || d.getDay() === 6); k += 1) d.setDate(d.getDate() + 1);
    return { kind: 'weekdays', next: d };
  }

  m = /^weekly\s+([a-z]{3})[a-z]*\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    const want = DAYS[m[1]];
    const [h, mi] = [Number(m[2]), Number(m[3])];
    if (want === undefined) return { kind: 'weekly', next: null, error: 'unknown day' };
    if (h > 23 || mi > 59) return { kind: 'weekly', next: null, error: 'time out of range' };
    const d = at(from, h, mi);
    if (d <= from) d.setDate(d.getDate() + 1);
    for (let k = 0; k < 7 && d.getDay() !== want; k += 1) d.setDate(d.getDate() + 1);
    return { kind: 'weekly', next: d };
  }

  return { kind: 'invalid', next: null, error: `unparseable schedule: '${schedule}'` };
}

/* ------------------------------------------------------------------- jobs -- */

const bool = (v, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const s = String(v).trim().toLowerCase();
  if (['false', 'no', 'off', '0'].includes(s)) return false;
  if (['true', 'yes', 'on', '1'].includes(s)) return true;
  return dflt;
};

const int = (v, dflt) => {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) ? n : dflt;
};

const str = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** The same refusal list runner.ps1 applies, minus the ones that need the filesystem. */
export function readJob(file, text, now = new Date()) {
  const doc = splitJobFile(text);
  const front = doc.front;
  const refusals = [];

  if (!doc.fenced) refusals.push('missing-frontmatter');

  const stem = file.replace(/\.md$/i, '');
  let name = str(front.name).trim();
  if (!name) {
    refusals.push('missing-name');
    name = stem;
  } else if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    refusals.push('bad-name');
  }

  const schedule = str(front.schedule).trim();
  if (!schedule) refusals.push('missing-schedule');

  const model = str(front.model).trim();
  if (!model) refusals.push('missing-model');

  // The refusal this queue exists for. See JOBS.md §4.
  const terminalCondition = str(front.terminal_condition).trim();
  if (!terminalCondition) refusals.push('missing-terminal_condition');

  if (!doc.body.trim()) refusals.push('empty-prompt');
  if (doc.body.length > 24000) refusals.push('prompt-too-long');

  const occ = nextOccurrence(schedule, now);
  if (occ.error) refusals.push('bad-schedule');

  return {
    name,
    file,
    schedule,
    scheduleKind: occ.kind,
    nextOccurrence: occ.next ? occ.next.toISOString() : null,
    model,
    enabled: bool(front.enabled, true),
    project: str(front.project).trim(),
    cwd: str(front.cwd).trim(),
    maxTurns: int(front.max_turns, 30),
    timeoutMinutes: int(front.timeout_minutes, 30),
    catchupHours: int(front.catchup_hours, 6),
    permissionMode: str(front.permission_mode).trim(),
    mcp: Boolean(str(front.mcp_config).trim()),
    terminalCondition,
    promptChars: doc.body.length,
    valid: refusals.length === 0,
    refusals,
  };
}

async function readDir(dir, filter) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter(filter).map((e) => e.name).sort();
  } catch {
    return null;
  }
}

async function readJobs(dir, now) {
  const names = await readDir(dir, (e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('_'));
  if (!names) return { list: [], present: false };
  const list = [];
  for (const name of names) {
    try {
      list.push(readJob(name, await readFile(join(dir, name), 'utf8'), now));
    } catch {
      list.push({ name: name.replace(/\.md$/, ''), file: name, valid: false, refusals: ['unreadable'] });
    }
  }
  return { list, present: true };
}

/** A preset is a job file that is not in `jobs/` — the runner never sees one. */
async function readPresets(dir, now) {
  const names = await readDir(dir, (e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('_'));
  if (!names) return [];
  const list = [];
  for (const name of names) {
    let text = '';
    try {
      text = await readFile(join(dir, name), 'utf8');
    } catch {
      continue;
    }
    const job = readJob(name, text, now);
    const body = splitJobFile(text).body;
    // The first paragraph, unwrapped — a prompt body is hard-wrapped at ~95 columns,
    // so taking the first *line* would end the summary mid-clause every time.
    const para = [];
    for (const raw of body.split('\n')) {
      const l = raw.trim();
      if (!l || l.startsWith('#') || l.startsWith('>') || l.startsWith('-') || l.startsWith('|')) {
        if (para.length) break;
        continue;
      }
      para.push(l);
    }
    const joined = para.join(' ').replace(/\*\*/g, '');
    const summary = joined.length > 190 ? `${joined.slice(0, 189).replace(/[\s,;:]+\S*$/, '')}…` : joined;
    list.push({
      name: job.name,
      file: name,
      model: job.model,
      schedule: job.schedule,
      enabled: job.enabled,
      valid: job.valid,
      refusals: job.refusals,
      terminalCondition: job.terminalCondition,
      summary,
    });
  }
  return list;
}

/** Receipts, newest first. A receipt is the record of one occurrence having run. */
async function readRuns(dir, limit = 40) {
  const days = await readDir(dir, (e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name));
  if (!days) return { list: [], present: false };
  const out = [];
  for (const day of days.slice().reverse()) {
    const files = await readDir(join(dir, day), (e) => e.isFile() && e.name.endsWith('.json'));
    if (!files) continue;
    for (const f of files.slice().reverse()) {
      const path = join(dir, day, f);
      try {
        const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
        const r = JSON.parse(text);
        out.push({
          day,
          file: f,
          job: r.job ?? f.split('.')[0],
          occurrence: r.occurrence ?? null,
          occurrenceAt: r.occurrenceAt ?? null,
          startedAt: r.startedAt ?? null,
          finishedAt: r.finishedAt ?? null,
          durationMs: r.durationMs ?? null,
          status: r.status ?? 'unknown',
          exitCode: r.exitCode ?? null,
          model: r.model ?? null,
          sessionId: r.sessionId ?? null,
          costUsd: r.costUsd ?? null,
          numTurns: r.numTurns ?? null,
          forced: Boolean(r.forced),
          out: r.out ?? null,
          error: r.error ?? null,
          writtenAt: info.mtime.toISOString(),
        });
      } catch {
        out.push({ day, file: f, job: f.split('.')[0], status: 'unreadable' });
      }
      if (out.length >= limit) return { list: out, present: true, truncated: true };
    }
  }
  return { list: out, present: true, truncated: false };
}

/* -------------------------------------------------------------- the gate -- */

/**
 * The two arming prerequisites, as facts about this machine. Cached briefly: the
 * `schtasks` query costs ~60ms and the page polls.
 *
 * `armed` is the AND of both. Nothing here can set it — that is the point.
 */
async function readArming() {
  const now = Date.now();
  if (armCache.value && now - armCache.at < ARM_TTL_MS) return { ...armCache.value, cached: true };

  const dcgPath = which('dcg');
  const dcg = {
    installed: Boolean(dcgPath),
    path: dcgPath,
    probe: 'Get-Command dcg',
    why: 'the destructive-command guard. runner.ps1 executes nothing without it, and has no override.',
  };

  let task = {
    registered: false,
    name: TASK_NAME,
    state: null,
    probe: `schtasks /query /TN ${TASK_NAME}`,
    why: 'nothing polls the queue until this exists. ARM.md step 3 — the command is commented out.',
  };
  try {
    const q = await run('schtasks.exe', ['/query', '/TN', TASK_NAME, '/FO', 'LIST'], { timeout: 4000 });
    if (q.code === 0 && /TaskName:/i.test(q.stdout)) {
      const m = /Status:\s*(.+)/i.exec(q.stdout);
      task = { ...task, registered: true, state: m ? m[1].trim() : 'unknown' };
    }
  } catch {
    /* absent is the expected answer; a failed query is not an error here */
  }

  const value = { armed: dcg.installed && task.registered, dcg, task };
  armCache = { at: now, value };
  return { ...value, cached: false };
}

/* ------------------------------------------------------------------ route -- */

export async function readQueue(now = new Date()) {
  const dir = queueDir();
  const jobsDir = join(dir, 'jobs');
  const runsDir = join(dir, 'runs');
  const presetsDir = join(dir, 'presets');
  const warnings = [];

  if (!existsSync(dir)) {
    return {
      ok: true,
      exists: false,
      dir,
      armed: false,
      arming: await readArming(),
      counts: { jobs: 0, valid: 0, refused: 0, presets: 0, runs: 0 },
      jobs: [],
      presets: [],
      runs: [],
      warnings: [`queue directory not found: ${dir}`],
    };
  }

  const [jobs, presets, runs, arming] = await Promise.all([
    readJobs(jobsDir, now),
    readPresets(presetsDir, now),
    readRuns(runsDir),
    readArming(),
  ]);

  if (!jobs.present) warnings.push(`no jobs directory at ${jobsDir}`);
  const refused = jobs.list.filter((j) => !j.valid);
  for (const j of refused) warnings.push(`${j.file} refused: ${j.refusals.join(', ')}`);

  return {
    ok: true,
    exists: true,
    dir,
    jobsDir,
    runsDir,
    presetsDir,
    runner: join(dir, 'runner.ps1'),
    docs: { spec: join(dir, 'JOBS.md'), arm: join(dir, 'ARM.md') },
    armed: arming.armed,
    arming: { dcg: arming.dcg, task: arming.task },
    prerequisites: [
      {
        id: 'dcg',
        label: 'destructive-command guard installed',
        met: arming.dcg.installed,
        detail: arming.dcg.installed ? arming.dcg.path : 'not on PATH',
        why: arming.dcg.why,
      },
      {
        id: 'task',
        label: `scheduled task ${TASK_NAME} registered`,
        met: arming.task.registered,
        detail: arming.task.registered ? `state ${arming.task.state}` : 'not registered',
        why: arming.task.why,
      },
    ],
    counts: {
      jobs: jobs.list.length,
      valid: jobs.list.length - refused.length,
      refused: refused.length,
      presets: presets.length,
      runs: runs.list.length,
    },
    jobs: jobs.list,
    presets,
    runs: runs.list,
    runsTruncated: Boolean(runs.truncated),
    warnings,
  };
}

export async function getQueue(_req, res) {
  const dir = queueDir();
  const now = Date.now();
  if (cache.payload && cache.dir === dir && now - cache.at < CACHE_TTL_MS) {
    res.json({ ...cache.payload, cached: true });
    return;
  }
  try {
    const payload = await readQueue();
    cache = { at: now, payload, dir };
    res.json({ ...payload, cached: false });
  } catch (err) {
    // A queue that cannot be read is reported as unreadable, not as an armed one.
    res.status(500).json({ ok: false, error: String(err?.message ?? err), dir, armed: false });
  }
}
