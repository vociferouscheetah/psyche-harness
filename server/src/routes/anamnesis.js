/**
 * GET /api/anamnesis — the re-entry brief.
 *
 * Answers one question — *what happened while you were away, and where do you
 * pick up* — from state that already exists on disk. It computes nothing the
 * vault does not already know.
 *
 * THE AWAY WINDOW. The caller passes `since` (a localStorage heartbeat from the
 * browser). Everything below is scoped to `[since, now]`. No `since` means the
 * last 24 hours. A `since` in the future is clock skew and collapses to a zero
 * window; a `since` older than 30 days is clamped, so a long absence does not
 * turn a re-entry brief into a full-vault audit.
 * Both cases are reported in `window`, never silently corrected.
 *
 * SIX READINGS, in the order the brief presents them:
 *   a. sessions that ran in the window  — Wiki/sessions/live/*.md + the index (+ adapters)
 *   b. +Inbox arrivals                  — +Inbox/ mtimes and frontmatter
 *   c. pending judgment                 — Doctrine + Wiki, RE-DERIVED (see below)
 *   d. where you left off, per project  — the newest session per cwd
 *   e. queue receipts                   — queue/runs/, empty while disarmed
 *   f. vault deltas                     — `git log --since`, mtimes as fallback
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, posix, basename } from 'node:path';
import { config } from '../config.js';
import { run, which } from '../exec.js';
import { listSessions as listAdapterSessions } from '../transcripts.js';
import { obsidianUri, readFrontmatter } from '../vault.js';
import { queueDir } from './queue.js';

/* ----------------------------------------------------------- constants -- */

export const LIVE_REL = 'Wiki/sessions/live';
export const INDEX_REL = 'Wiki/sessions/session-index.md';
export const INBOX_REL = '+Inbox';
export const DOCTRINE_REL = 'Doctrine';
export const WIKI_REL = 'Wiki';

/** No `since` from the browser means "since yesterday". */
export const DEFAULT_AWAY_MS = 24 * 60 * 60 * 1000;
/** A brief, not an audit. Anything older than this is clamped and said so. */
export const MAX_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

/** Folders that are never walked, for any reading, by any code path here. */
const NEVER_WALK = new Set(['99-Meta', '.obsidian', '.git', '.trash', 'Raw']);

/** Caps. A brief that scrolls forever is not a brief. */
const MAX_STREAM = 60;
const MAX_PROJECTS = 12;
const MAX_NOTABLE = 8;
const MAX_COMMITS = 12;

const CACHE_TTL_MS = 15_000;
let cache = { at: 0, key: null, payload: null };

/* ------------------------------------------------------------- helpers -- */

function vaultRecord() {
  return config.vaults[0] ?? null;
}

export function toEpoch(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])).getTime();
  }
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
}

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

export function projectLabel(cwd, project) {
  if (cwd) {
    const clean = String(cwd).replace(/[\\/]+$/, '');
    const leaf = basename(clean);
    if (leaf) return leaf;
  }
  if (!project) return 'unknown';
  const parts = String(project).split('--');
  const tail = parts[parts.length - 1] ?? project;
  return tail.split('-').filter(Boolean).slice(-1)[0] ?? project;
}

function samePath(a, b) {
  if (!a || !b) return false;
  const norm = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

export function knownProject(cwd) {
  if (!cwd) return null;
  const hit = config.projects.find((p) => samePath(p.path, cwd));
  return hit ? hit.name : null;
}

async function readDirSafe(dir, filter) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter(filter).map((e) => e.name).sort();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------- window --- */

export function computeWindow(sinceParam, nowMs = Date.now()) {
  const requested = sinceParam ? String(sinceParam) : null;
  const parsed = toEpoch(requested);
  let since = parsed;
  let defaulted = false;
  let skewed = false;
  let clamped = false;

  if (since == null) {
    since = nowMs - DEFAULT_AWAY_MS;
    defaulted = true;
  }
  if (since > nowMs) {
    since = nowMs;
    skewed = true;
  }
  if (nowMs - since > MAX_LOOKBACK_MS) {
    since = nowMs - MAX_LOOKBACK_MS;
    clamped = true;
  }

  const ms = Math.max(0, nowMs - since);
  return {
    since: iso(since),
    sinceEpoch: since,
    until: iso(nowMs),
    untilEpoch: nowMs,
    ms,
    hours: Math.round((ms / 3_600_000) * 10) / 10,
    days: Math.round((ms / 86_400_000) * 10) / 10,
    requested,
    defaulted,
    skewed,
    clamped,
  };
}

/* ------------------------------------------------- (a) + (d) sessions --- */

async function readLiveSessions(root, win) {
  const dir = join(root, ...LIVE_REL.split('/'));
  const names = await readDirSafe(dir, (e) => e.isFile() && e.name.endsWith('.md'));
  if (!names) return { bridged: false, inWindow: [], total: 0 };

  const inWindow = [];
  const seenIds = new Set();

  for (const name of names) {
    const file = join(dir, name);
    let text;
    let mtimeMs;
    try {
      const [t, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      text = t;
      mtimeMs = info.mtimeMs;
    } catch {
      continue;
    }
    const { front } = readFrontmatter(text);
    if (front.kind !== 'session-record') continue;

    const lastMs = toEpoch(front.last_activity) ?? mtimeMs;
    const startedMs = toEpoch(front.started);
    const ran =
      (Number.isFinite(lastMs) && lastMs >= win.sinceEpoch) ||
      (Number.isFinite(startedMs) && startedMs >= win.sinceEpoch);
    if (!ran) continue;

    const id = front.session_id ?? name.replace(/\.md$/, '');
    seenIds.add(id);
    const notePath = posix.join(LIVE_REL, name);
    const cwd = front.cwd ?? '';
    const title = front.title ?? '(untitled session)';
    const harness = front.harness ?? 'claude';
    inWindow.push({
      id,
      harness,
      autoTitled: front.auto_titled === true || harness === 'agy',
      title,
      untitled: /^\(untitled/.test(title),
      project: front.project ?? '',
      label: projectLabel(cwd, front.project),
      cwd,
      knownProject: knownProject(cwd),
      status: front.status ?? 'idle',
      kind: front.session_kind ?? harness,
      started: front.started ?? null,
      startedEpoch: startedMs,
      lastActivity: front.last_activity ?? iso(mtimeMs),
      lastActivityEpoch: lastMs,
      notePath,
      noteUri: obsidianUri(root, notePath),
      source: 'live',
    });
  }

  // Merge non-Claude harness sessions (`agy`, `grok`) when explicitly requested via env.
  if (process.env.PSYCHE_ANAMNESIS_ADAPTERS === '1') {
    try {
      const direct = await listAdapterSessions({ includeClaude: false });
      for (const s of direct) {
        if (!s?.id || seenIds.has(s.id)) continue;
        const lastMs = toEpoch(s.lastActivity);
        const startedMs = toEpoch(s.startedAt);
        const ran =
          (Number.isFinite(lastMs) && lastMs >= win.sinceEpoch && lastMs <= win.untilEpoch) ||
          (Number.isFinite(startedMs) && startedMs >= win.sinceEpoch && startedMs <= win.untilEpoch);
        if (!ran) continue;
        seenIds.add(s.id);
        const cwd = s.cwd ?? '';
        const title = s.title ?? '(untitled session)';
        inWindow.push({
          id: s.id,
          harness: s.harness,
          autoTitled: Boolean(s.autoTitled),
          title,
          untitled: /^\(untitled/.test(title),
          project: s.project ?? '',
          label: projectLabel(cwd, s.project),
          cwd,
          knownProject: knownProject(cwd),
          status: s.status ?? (s.live ? 'live' : 'idle'),
          kind: s.harness ?? '',
          started: s.startedAt ?? null,
          startedEpoch: startedMs,
          lastActivity: s.lastActivity ?? null,
          lastActivityEpoch: lastMs,
          notePath: '',
          noteUri: null,
          source: 'live',
        });
      }
    } catch {
      /* adapter errors must not fail the brief */
    }
  }

  inWindow.sort((a, b) => (b.lastActivityEpoch ?? 0) - (a.lastActivityEpoch ?? 0));
  return { bridged: true, inWindow, total: names.length };
}

/** Local calendar day, as a comparable string. */
const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

async function readIndexRows(root, win, seen) {
  if (localDay(win.sinceEpoch) === localDay(win.untilEpoch)) {
    return {
      present: true,
      consulted: false,
      reason: 'the window does not cross a calendar day; the index records dates, not times',
      rows: [],
    };
  }
  const file = join(root, ...INDEX_REL.split('/'));
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return { present: false, consulted: false, reason: 'no session index yet', rows: [] };
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    const [date, project, rawTitle, turns, rawId] = cells;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const id = rawId.replace(/`/g, '').trim();
    if (!id || seen.has(id)) continue;
    const dayMs = toEpoch(date);
    if (dayMs == null || dayMs + 86_399_999 < win.sinceEpoch) continue;
    const title = rawTitle.replace(/^\*\(|\)\*$/g, '').replace(/^\*|\*$/g, '').trim();
    rows.push({
      id,
      harness: 'claude',
      autoTitled: false,
      title: title === 'untitled' || !title ? '(untitled session)' : title,
      untitled: !title || /untitled/i.test(title),
      project,
      label: projectLabel('', project),
      cwd: '',
      knownProject: null,
      status: 'archived',
      kind: '',
      started: null,
      startedEpoch: null,
      lastActivity: date,
      lastActivityEpoch: dayMs,
      turns: Number.parseInt(turns, 10) || 0,
      notePath: INDEX_REL,
      noteUri: null,
      dateOnly: true,
      source: 'index',
    });
  }
  rows.sort((a, b) => (b.lastActivityEpoch ?? 0) - (a.lastActivityEpoch ?? 0));
  return { present: true, consulted: true, reason: null, rows };
}

function perProject(sessions, archived = []) {
  const groups = new Map();
  for (const s of sessions) {
    const key = (s.cwd || s.project || s.label || 'unknown').toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        label: s.label,
        project: s.project,
        cwd: s.cwd,
        knownProject: s.knownProject,
        sessions: 0,
        lastActivityEpoch: -1,
        last: null,
      };
      groups.set(key, g);
    }
    g.sessions += 1;
    if (!g.cwd && s.cwd) g.cwd = s.cwd;
    if (!g.knownProject && s.knownProject) g.knownProject = s.knownProject;
    if ((s.lastActivityEpoch ?? 0) > g.lastActivityEpoch) {
      g.lastActivityEpoch = s.lastActivityEpoch ?? 0;
      g.last = {
        id: s.id,
        harness: s.harness ?? 'claude',
        title: s.title,
        lastActivity: s.lastActivity,
        status: s.status,
        kind: s.kind,
        notePath: s.notePath,
        noteUri: s.noteUri,
      };
    }
  }
  for (const a of archived) {
    for (const g of groups.values()) {
      if (g.project && a.project && g.project === a.project) {
        g.sessions += 1;
        g.archived = (g.archived ?? 0) + 1;
        break;
      }
    }
  }

  return [...groups.values()]
    .sort((a, b) => b.lastActivityEpoch - a.lastActivityEpoch)
    .slice(0, MAX_PROJECTS)
    .map((g) => ({ ...g, archived: g.archived ?? 0, lastActivity: iso(g.lastActivityEpoch) }));
}

/* ------------------------------------------------------- (b) the inbox -- */

async function readInbox(root, win) {
  const dir = join(root, INBOX_REL);
  const names = await readDirSafe(dir, (e) => e.isFile() && !e.name.startsWith('.'));
  if (!names) return { present: false, arrivals: [], pending: 0 };

  const arrivals = [];
  for (const name of names) {
    const file = join(dir, name);
    let info;
    try {
      info = await stat(file);
    } catch {
      continue;
    }
    let front = null;
    if (name.endsWith('.md')) {
      try {
        front = readFrontmatter(await readFile(file, 'utf8')).front;
      } catch {
        /* an unreadable drop is still an arrival */
      }
    }
    const stampedMs = toEpoch(front?.created ?? front?.date ?? front?.captured);
    const nameDateMs =
      stampedMs == null && info.mtimeMs > win.untilEpoch
        ? toEpoch(/^(\d{4}-\d{2}-\d{2})\b/.exec(name)?.[1])
        : null;
    const atMs = stampedMs ?? nameDateMs ?? info.mtimeMs;
    if (atMs < win.sinceEpoch) continue;
    const rel = posix.join(INBOX_REL, name);
    arrivals.push({
      name,
      path: rel,
      title: front?.title ?? name.replace(/\.md$/, ''),
      kind: front?.kind ?? (name.includes('.') ? name.split('.').pop() : 'file'),
      provenance: front?.provenance ?? null,
      verified: front?.verified ?? null,
      at: iso(atMs),
      atEpoch: atMs,
      stamped: stampedMs != null,
      uri: name.endsWith('.md') ? obsidianUri(root, rel) : null,
    });
  }
  arrivals.sort((a, b) => b.atEpoch - a.atEpoch);
  return { present: true, arrivals, pending: names.filter((n) => n.endsWith('.md')).length };
}

/* -------------------------------------------------- (c) pending counts -- */

async function walkMarkdown(dir, out, depth = 0) {
  if (depth > 4) return out;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (NEVER_WALK.has(e.name) || e.name.startsWith('.')) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'live') continue;
      await walkMarkdown(full, out, depth + 1);
    } else if (e.isFile() && e.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

async function readPending(root) {
  const warnings = [];
  let doctrine = 0;
  let doctrineFiles = 0;
  const doctrineDir = join(root, DOCTRINE_REL);
  const doctrineNames = await readDirSafe(doctrineDir, (e) => e.isFile() && e.name.endsWith('.md'));
  if (doctrineNames) {
    for (const name of doctrineNames) {
      try {
        const text = await readFile(join(doctrineDir, name), 'utf8');
        const hits = text.match(/^\*\*Status:\*\*\s*adopted-pending\s*$/gm);
        if (hits?.length) {
          doctrine += hits.length;
          doctrineFiles += 1;
        }
      } catch {
        warnings.push(`Doctrine/${name} unreadable`);
      }
    }
  } else {
    warnings.push('Doctrine/ not present');
  }

  let unverified = 0;
  const files = await walkMarkdown(join(root, WIKI_REL), []);
  for (const file of files) {
    try {
      if (readFrontmatter(await readFile(file, 'utf8')).front.verified === false) unverified += 1;
    } catch {
      /* skip */
    }
  }

  return {
    doctrine,
    doctrineFiles,
    unverified,
    wikiScanned: files.length,
    derived: true,
    note: 'Recomputed from the markdown. The Ledger is where these are decided.',
    warnings,
  };
}

/* ------------------------------------------------- (e) queue receipts --- */

async function readReceipts(win) {
  const dir = join(queueDir(), 'runs');
  const days = await readDirSafe(dir, (e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name));
  if (!days) {
    return {
      present: false,
      receipts: [],
      note: 'Nocturne has never run. `queue/runs/` does not exist yet.',
    };
  }
  const receipts = [];
  for (const day of days.slice().reverse()) {
    const files = await readDirSafe(join(dir, day), (e) => e.isFile() && e.name.endsWith('.json'));
    if (!files) continue;
    for (const f of files.slice().reverse()) {
      const path = join(dir, day, f);
      let r;
      let mtimeMs;
      try {
        const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)]);
        r = JSON.parse(text);
        mtimeMs = info.mtimeMs;
      } catch {
        continue;
      }
      const atMs = toEpoch(r.finishedAt ?? r.startedAt ?? r.occurrenceAt) ?? mtimeMs;
      if (atMs < win.sinceEpoch) continue;
      receipts.push({
        day,
        file: f,
        job: r.job ?? f.split('.')[0],
        status: r.status ?? 'unknown',
        exitCode: r.exitCode ?? null,
        durationMs: r.durationMs ?? null,
        costUsd: r.costUsd ?? null,
        sessionId: r.sessionId ?? null,
        at: iso(atMs),
        atEpoch: atMs,
      });
      if (receipts.length >= 20) break;
    }
  }
  receipts.sort((a, b) => b.atEpoch - a.atEpoch);
  return {
    present: true,
    receipts,
    note: receipts.length ? null : 'Nothing ran. Nocturne is disarmed and there is no override.',
  };
}

/* ---------------------------------------------------- (f) vault deltas -- */

async function readVaultDeltas(root, win) {
  const gitExe = which('git');
  const excluded = (p) => p.startsWith('99-Meta/') || p.startsWith('.obsidian/') || p.startsWith('Raw/');
  if (gitExe) {
    const res = await run(
      gitExe,
      ['-C', root, 'log', `--since=${win.since}`, '--name-status', '--no-renames', '--date=iso-strict',
       '--pretty=format:\u0001%H\u0001%aI\u0001%s'],
      { cwd: root, timeout: 8000 },
    );
    if (res.ok && res.code === 0) {
      const commits = [];
      const added = new Set();
      const changed = new Set();
      const sessionChurn = new Set();
      let current = null;
      for (const line of res.stdout.split('\n')) {
        if (line.startsWith('\u0001')) {
          const [, sha, at, subject] = line.split('\u0001');
          current = { sha: sha.slice(0, 7), at, subject, added: 0, changed: 0 };
          commits.push(current);
          continue;
        }
        const m = /^([AMDRC])\d*\t(.+)$/.exec(line.trim());
        if (!m || !current) continue;
        const status = m[1];
        const path = m[2].split('\t').pop().replace(/\\/g, '/');
        if (!path.endsWith('.md') || excluded(path)) continue;
        if (path.startsWith(`${LIVE_REL}/`)) {
          sessionChurn.add(path);
          continue;
        }
        if (status === 'A' || status === 'R' || status === 'C') {
          added.add(path);
          current.added += 1;
        } else if (status === 'M') {
          changed.add(path);
          current.changed += 1;
        }
      }
      return {
        method: 'git',
        commits: commits.filter((c) => c.added + c.changed > 0).slice(0, MAX_COMMITS),
        commitCount: commits.length,
        added: added.size,
        changed: changed.size,
        sessionNotes: sessionChurn.size,
        notes: [...added].slice(0, 12),
        error: null,
      };
    }
  }

  const files = [
    ...(await walkMarkdown(join(root, WIKI_REL), [])),
    ...(await walkMarkdown(join(root, DOCTRINE_REL), [])),
  ];
  const touched = [];
  for (const file of files) {
    try {
      const info = await stat(file);
      if (info.mtimeMs >= win.sinceEpoch) {
        touched.push(file.replace(root, '').replace(/^[\\/]/, '').replace(/\\/g, '/'));
      }
    } catch {
      /* skip */
    }
  }
  return {
    method: 'mtime',
    commits: [],
    commitCount: 0,
    added: 0,
    changed: touched.length,
    sessionNotes: 0,
    notes: touched.slice(0, 12),
    error: gitExe ? 'git log failed; fell back to mtimes' : 'git not on PATH; fell back to mtimes',
  };
}

/* --------------------------------------------------------- the stream --- */

function buildStream(sessions, inbox, receipts, vault) {
  const stream = [];
  for (const s of sessions) {
    stream.push({
      at: s.lastActivity,
      atEpoch: s.lastActivityEpoch ?? 0,
      kind: 'session',
      harness: s.harness ?? 'claude',
      title: s.title,
      detail: s.label,
      sub: null,
      id: s.id,
      project: s.knownProject,
      cwd: s.cwd,
      approximate: Boolean(s.dateOnly),
    });
  }
  for (const a of inbox) {
    stream.push({
      at: a.at,
      atEpoch: a.atEpoch,
      kind: 'inbox',
      title: a.title,
      detail: a.kind,
      sub: a.provenance ? `provenance ${a.provenance}` : null,
      id: a.name,
      approximate: !a.stamped,
    });
  }
  for (const r of receipts) {
    stream.push({
      at: r.at,
      atEpoch: r.atEpoch,
      kind: 'run',
      title: r.job,
      detail: r.status,
      sub: r.exitCode == null ? null : `exit ${r.exitCode}`,
      id: r.file,
      approximate: false,
    });
  }
  for (const c of vault.commits) {
    stream.push({
      at: c.at,
      atEpoch: toEpoch(c.at) ?? 0,
      kind: 'vault',
      title: c.subject,
      detail: `${c.added ? `+${c.added}` : ''}${c.added && c.changed ? ' · ' : ''}${c.changed ? `~${c.changed}` : ''}`.trim() || 'no notes',
      sub: null,
      id: c.sha,
      approximate: false,
    });
  }
  stream.sort((a, b) => b.atEpoch - a.atEpoch);
  return stream.slice(0, MAX_STREAM);
}

/* ---------------------------------------------------------- the route --- */

export async function buildAnamnesis(sinceParam, nowMs = Date.now()) {
  const vault = vaultRecord();
  const win = computeWindow(sinceParam, nowMs);
  if (!vault?.path) {
    return { ok: false, error: 'no vault configured in psyche.config.json', window: win };
  }
  const root = vault.path;
  const warnings = [];

  const live = await readLiveSessions(root, win);
  const seen = new Set(live.inWindow.map((s) => s.id));
  const [index, inbox, pending, queue, deltas] = await Promise.all([
    readIndexRows(root, win, seen),
    readInbox(root, win),
    readPending(root),
    readReceipts(win),
    readVaultDeltas(root, win),
  ]);

  if (!live.bridged) warnings.push('The bridge has not written any session notes.');
  if (!inbox.present) warnings.push('+Inbox/ is not present.');
  if (deltas.error) warnings.push(deltas.error);
  warnings.push(...pending.warnings);

  const sessions = [...live.inWindow, ...index.rows];
  const projects = perProject(live.inWindow, index.rows);
  const byProject = projects.map((p) => ({ label: p.label, cwd: p.cwd, count: p.sessions }));
  const notable = sessions.filter((s) => !s.untitled).slice(0, MAX_NOTABLE);

  return {
    ok: true,
    generatedAt: iso(nowMs),
    vault: { name: basename(root), path: root },
    window: win,
    /* (a) */
    sessions: {
      count: sessions.length,
      live: live.inWindow.length,
      fromIndex: index.rows.length,
      known: live.total,
      bridged: live.bridged,
      indexPresent: index.present,
      indexConsulted: index.consulted,
      indexReason: index.reason,
      byProject,
      notable: notable.map((s) => ({
        id: s.id,
        harness: s.harness ?? 'claude',
        autoTitled: Boolean(s.autoTitled),
        title: s.title,
        label: s.label,
        kind: s.kind,
        status: s.status,
        lastActivity: s.lastActivity,
        source: s.source,
      })),
    },
    /* (b) */
    inbox: {
      present: inbox.present,
      count: inbox.arrivals.length,
      pending: inbox.pending,
      items: inbox.arrivals,
    },
    /* (c) */
    pending: {
      doctrine: pending.doctrine,
      doctrineFiles: pending.doctrineFiles,
      unverified: pending.unverified,
      inbox: inbox.pending,
      total: pending.doctrine + pending.unverified + inbox.pending,
      wikiScanned: pending.wikiScanned,
      derived: pending.derived,
      note: pending.note,
    },
    /* (d) */
    projects,
    /* (e) */
    queue: {
      present: queue.present,
      count: queue.receipts.length,
      receipts: queue.receipts,
      note: queue.note,
    },
    /* (f) */
    deltas,
    /* the six, merged on time */
    stream: buildStream(live.inWindow.concat(index.rows), inbox.arrivals, queue.receipts, deltas),
    warnings: warnings.filter(Boolean),
  };
}

export async function getAnamnesis(req, res) {
  const since = req?.query?.since ?? null;
  const key = String(since ?? '');
  const now = Date.now();
  if (cache.payload && cache.key === key && now - cache.at < CACHE_TTL_MS) {
    res.json({ ...cache.payload, cached: true });
    return;
  }
  try {
    const payload = await buildAnamnesis(since, now);
    if (payload.ok) cache = { at: now, key, payload };
    res.status(payload.ok ? 200 : 500).json({ ...payload, cached: false });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message ?? err) });
  }
}
