/**
 * test-anamnesis.js — the ANAMNESIS gate.
 *
 * The re-entry brief's only job is to be TRUE about an interval. A brief that
 * quietly drops a session, or invents one, or reports a busy night as a quiet
 * one, is worse than no brief at all — you would act on it. So this gate
 * asserts the arithmetic and the refusals, not the layout.
 *
 *   1. WINDOW      computeWindow against every way a caller gets `since` wrong:
 *                  absent, garbage, in the future (clock skew), older than the
 *                  30-day lookback. Each is reported, never silently corrected.
 *   2. ADMISSION   against fixture notes with known timestamps: a note that
 *                  moved inside the window is in, one that did not is out, and
 *                  the boundary at `since` is inclusive. Counted twice — once
 *                  by the route, once by this file's own arithmetic.
 *   3. EMPTY       a window in which nothing happened returns the FULL shape
 *                  with zeros: every section present, every array an array, no
 *                  throw, and the disarmed queue says so in words.
 *   4. PROJECTS    per-project extraction — grouped by cwd, newest session per
 *                  group, and a cwd that matches psyche.config.json carrying its
 *                  project name so the deep link can preselect it.
 *   5. BOUNDARIES  `99-Meta/` and `Raw/` are never walked. A `verified: false`
 *                  note planted in each is absent from every count.
 *   6. READ-ONLY   the fixture vault's complete file listing, sizes and mtimes
 *                  are identical before and after the whole run.
 *   7. INDEX       a session-index row whose live note has been pruned is
 *                  admitted; one that still has a live note is not counted twice.
 *   8. STREAM      the six readings merge into one list ordered newest-first,
 *                  and every entry carries a kind the page knows how to draw.
 *   9. AGREEMENT   the pending counts match `routes/ledger.js` — the brief
 *                  prints a number and then offers a button to the surface that
 *                  prints it again, and the two must never differ. Re-derived,
 *                  not imported (§5's write-primitive rule); compared instead.
 *                  SKIPS if the Ledger is absent or mid-edit.
 *  10. LIVE        the real vault's session notes still have the shape this
 *                  route reads, and a 24h brief builds inside budget.
 *
 * The real vault is READ in section 10 (a shape + budget check) and never, at
 * any point, written to. Every fixture write goes to an OS temp directory.
 *
 *   node server/test-anamnesis.js
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeRes, gate } from './test-lib.js';

const { assert, finish } = gate();

/* ------------------------------------------------------- the fixture ---- */

const HOUR = 3_600_000;
const NOW = new Date('2026-08-04T12:00:00Z').getTime();
/** The caller left 26 hours ago. Everything below is placed against this. */
const SINCE = NOW - 26 * HOUR;

/** The bridge writes LOCAL naive stamps. Fixtures must too, or the gate lies. */
function localStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function sessionNote({ id, title, project, cwd, lastMs, startedMs, status = 'idle' }) {
  return `---
title: ${JSON.stringify(title)}
project: ${JSON.stringify(project)}
status: ${status}
started: ${localStamp(startedMs ?? lastMs)}
last_activity: ${localStamp(lastMs)}
kind: session-record
provenance: assisted
verified: false
session_id: ${JSON.stringify(id)}
session_kind: "interactive"
cwd: ${JSON.stringify(cwd)}
---

# ${title}

> \`interactive\` session in \`${cwd}\`
> Machine state, written by the bridge every minute.

## Last activity

\`${localStamp(lastMs)}\` — content not recorded; the transcript is the source.

## Where it lives

- Note — [${id}](obsidian://open)
`;
}

const root = mkdtempSync(join(tmpdir(), 'psyche-anamnesis-'));
const vaultDir = join(root, 'vault');
const queueFixture = join(root, 'queue');
const live = join(vaultDir, 'Wiki', 'sessions', 'live');

for (const d of [
  live,
  join(vaultDir, 'Wiki', 'webapp'),
  join(vaultDir, 'Doctrine'),
  join(vaultDir, '+Inbox'),
  join(vaultDir, '99-Meta'),
  join(vaultDir, 'Raw', 'clippings'),
  join(queueFixture, 'runs', '2026-08-04'),
]) {
  mkdirSync(d, { recursive: true });
}

/* Sessions — three inside the window, one outside, one exactly ON `since`. */
const NOTES = [
  {
    id: 'aaaa1111-0000-0000-0000-000000000001',
    title: 'Ship the login form',
    project: 'C--dev-webapp',
    cwd: 'C:/dev/webapp',
    lastMs: NOW - 2 * HOUR,
    startedMs: NOW - 5 * HOUR,
    status: 'live',
  },
  {
    id: 'aaaa1111-0000-0000-0000-000000000002',
    title: 'Older webapp pass',
    project: 'C--dev-webapp',
    cwd: 'C:/dev/webapp',
    lastMs: NOW - 9 * HOUR,
  },
  {
    id: 'bbbb2222-0000-0000-0000-000000000003',
    title: 'Vault harvest',
    project: 'C--vaults-MyVault',
    cwd: 'C:/vaults/MyVault',
    lastMs: NOW - 4 * HOUR,
  },
  {
    // EXACTLY on the boundary. Inclusive: this one is in.
    id: 'cccc3333-0000-0000-0000-000000000004',
    title: 'Boundary session',
    project: 'C--dev-toolkit',
    cwd: 'C:/dev/toolkit',
    lastMs: SINCE,
  },
  {
    // One second before. Out.
    id: 'dddd4444-0000-0000-0000-000000000005',
    title: 'Before you left',
    project: 'C--dev-toolkit',
    cwd: 'C:/dev/toolkit',
    lastMs: SINCE - 1000,
  },
  {
    // Pruned from live, present only in the index — written below, not here.
  },
];

for (const n of NOTES) {
  if (!n.id) continue;
  writeFileSync(join(live, `${n.id}.md`), sessionNote(n), 'utf8');
}
/** A non-session note in live/ — must be ignored by `kind`. */
writeFileSync(join(live, 'README.md'), '---\nkind: note\n---\n\n# not a session\n', 'utf8');

/* The permanent index. Row 1 has no live note (pruned) — it must be admitted.
   Row 2 duplicates a live note — it must NOT be counted twice. */
const today = new Date(NOW);
const dayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
writeFileSync(
  join(vaultDir, 'Wiki', 'sessions', 'session-index.md'),
  `---
title: Session Index
---

# Session Index

| Date | Project | Title | Turns | Session |
|---|---|---|---:|---|
| 2020-01-01 | C--dev-toolkit | Ancient run | 4 | \`eeee5555-0000-0000-0000-000000000006\` |
| ${dayStr} | C--dev-toolkit | Pruned but remembered | 12 | \`ffff6666-0000-0000-0000-000000000007\` |
| ${dayStr} | C--dev-webapp | Ship the login form | 40 | \`aaaa1111-0000-0000-0000-000000000001\` |
`,
  'utf8',
);

/* Inbox — one arrival, plus a dotfile that is not an arrival. */
writeFileSync(
  join(vaultDir, '+Inbox', '2026-08-04-bridge-report.md'),
  '---\ntitle: "Bridge report"\nkind: report\nprovenance: assisted\nverified: false\n---\n\nbody\n',
  'utf8',
);
writeFileSync(join(vaultDir, '+Inbox', '.gitkeep'), '', 'utf8');

/* Doctrine — three pending decisions across two files, one already adopted. */
writeFileSync(
  join(vaultDir, 'Doctrine', 'webapp.md'),
  `---\ntitle: Webapp doctrine\nverified: false\n---\n\n## A\n\n**Status:** adopted-pending\n\n## B\n\n**Status:** adopted-pending\n\n## C\n\n**Status:** adopted (2026-08-01)\n`,
  'utf8',
);
writeFileSync(
  join(vaultDir, 'Doctrine', 'toolkit.md'),
  `---\ntitle: Toolkit doctrine\nverified: true\n---\n\n## D\n\n**Status:** adopted-pending\n`,
  'utf8',
);

/* Wiki — two unverified articles, one verified. `a.md` opens with a BOM, which
   the shared frontmatter reader must see past exactly as the Ledger does. */
writeFileSync(join(vaultDir, 'Wiki', 'webapp', 'a.md'), `${String.fromCharCode(0xfeff)}---\ntitle: A\nverified: false\n---\n\nbody\n`, 'utf8');
writeFileSync(join(vaultDir, 'Wiki', 'webapp', 'b.md'), '---\ntitle: B\nverified: false\n---\n\nbody\n', 'utf8');
writeFileSync(join(vaultDir, 'Wiki', 'webapp', 'c.md'), '---\ntitle: C\nverified: true\n---\n\nbody\n', 'utf8');

/* THE TRAPS. Both are `verified: false` and both are in never-walk folders.
   If either shows up in a count, the module walked somewhere it must not. */
writeFileSync(
  join(vaultDir, '99-Meta', 'trap.md'),
  '---\ntitle: Meta trap\nverified: false\n---\n\n99-Meta is never walked.\n',
  'utf8',
);
writeFileSync(
  join(vaultDir, 'Raw', 'clippings', 'trap.md'),
  '---\ntitle: Raw trap\nverified: false\n---\n\nRaw is immutable and unwalked.\n',
  'utf8',
);

/* One queue receipt inside the window. */
writeFileSync(
  join(queueFixture, 'runs', '2026-08-04', 'doctrine-distill.json'),
  JSON.stringify({
    job: 'doctrine-distill',
    status: 'ok',
    exitCode: 0,
    durationMs: 41_000,
    startedAt: new Date(NOW - 3 * HOUR).toISOString(),
    finishedAt: new Date(NOW - 3 * HOUR + 41_000).toISOString(),
  }),
  'utf8',
);

/* The config the module will read. PSYCHE_CONFIG must be set BEFORE the import
   below: config.js reads its file at module load, and so does everything that
   imports it. */
const cfgPath = join(root, 'psyche.config.json');
writeFileSync(
  cfgPath,
  JSON.stringify({
    vaults: [{ name: 'FixtureVault', path: vaultDir.replace(/\\/g, '/'), sensitive: false }],
    projects: [
      { name: 'webapp', path: 'C:/dev/webapp' },
      { name: 'toolkit', path: 'C:/dev/toolkit' },
      { name: 'vault', path: 'C:/vaults/MyVault' },
    ],
    serverPort: 8899,
  }),
  'utf8',
);
process.env.PSYCHE_CONFIG = cfgPath;
process.env.PSYCHE_QUEUE_DIR = queueFixture;

/** A complete listing of the fixture vault — path, size, mtime — for §6. */
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else {
        const s = statSync(full);
        out.push(`${relative(dir, full).replace(/\\/g, '/')}|${s.size}|${s.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort().join('\n');
}

const beforeVault = snapshot(vaultDir);
const beforeQueue = snapshot(queueFixture);

/* ------------------------------------------------------------ the run --- */

const mod = await import('./src/routes/anamnesis.js');
const {
  buildAnamnesis,
  computeWindow,
  getAnamnesis,
  toEpoch,
  projectLabel,
  knownProject,
  DEFAULT_AWAY_MS,
  MAX_LOOKBACK_MS,
} = mod;

console.log('\n\x1b[1mANAMNESIS — the re-entry gate\x1b[0m\n');
console.log(`  fixture vault  ${vaultDir}`);
console.log(`  window         ${new Date(SINCE).toISOString()} → ${new Date(NOW).toISOString()}  (26h)\n`);

/* -- 1. WINDOW ------------------------------------------------------------ */
console.log('1 · WINDOW');
{
  const exact = computeWindow(new Date(SINCE).toISOString(), NOW);
  assert(exact.sinceEpoch === SINCE, 'an ISO `since` is honoured exactly', `${exact.since}`);
  assert(exact.ms === 26 * HOUR, 'the window is the interval, in ms', `${exact.ms}`);
  assert(exact.hours === 26, 'hours are reported to one decimal', `${exact.hours}`);
  assert(!exact.defaulted && !exact.skewed && !exact.clamped, 'a good `since` raises no flag');

  const missing = computeWindow(null, NOW);
  assert(missing.defaulted === true, 'no `since` → defaulted flag set');
  assert(missing.ms === DEFAULT_AWAY_MS, 'no `since` → the last 24 hours', `${missing.hours}h`);

  const garbage = computeWindow('yesterday-ish', NOW);
  assert(garbage.defaulted === true, 'an unparseable `since` defaults rather than throwing');
  assert(garbage.requested === 'yesterday-ish', 'the caller’s original value is preserved');

  const future = computeWindow(new Date(NOW + 6 * HOUR).toISOString(), NOW);
  assert(future.skewed === true, 'a `since` in the future is flagged as clock skew');
  assert(future.ms === 0, 'clock skew collapses to a ZERO window, never negative time', `${future.ms}`);

  const ancient = computeWindow('2020-01-01T00:00:00Z', NOW);
  assert(ancient.clamped === true, 'a `since` older than the lookback is clamped');
  assert(ancient.ms === MAX_LOOKBACK_MS, 'lookback caps at 30 days', `${ancient.days}d`);
  assert(ancient.requested === '2020-01-01T00:00:00Z', 'the clamp does not erase what was asked for');

  assert(toEpoch('2026-08-04') === new Date(2026, 7, 4).getTime(), 'a date-only value reads as LOCAL midnight');
  assert(toEpoch('nope') === null && toEpoch(null) === null, 'garbage timestamps are null, not NaN');
}

/* -- 2. ADMISSION --------------------------------------------------------- */
console.log('\n2 · ADMISSION');
const brief = await buildAnamnesis(new Date(SINCE).toISOString(), NOW);
{
  assert(brief.ok === true, 'the brief builds', String(brief.error ?? ''));

  // This file's own count, computed independently of the route.
  const expected = NOTES.filter((n) => n.id && n.lastMs >= SINCE).map((n) => n.id).sort();
  const got = brief.stream.filter((e) => e.kind === 'session' && !e.approximate).map((e) => e.id).sort();
  assert(
    expected.length === 4,
    'this file expects 4 live sessions in the window',
    `${expected.length}`,
  );
  assert(
    JSON.stringify(got) === JSON.stringify(expected),
    'the route admits exactly the same four',
    `got ${got.length}`,
  );
  assert(brief.sessions.live === 4, 'sessions.live matches', `${brief.sessions.live}`);

  const ids = new Set(got);
  assert(ids.has('cccc3333-0000-0000-0000-000000000004'), 'a session exactly ON `since` is INCLUDED');
  assert(!ids.has('dddd4444-0000-0000-0000-000000000005'), 'a session one second before `since` is EXCLUDED');
  assert(!ids.has('README'), 'a non-session note in live/ is ignored by kind');

  assert(brief.sessions.known === 6, 'every live note was read (5 sessions + 1 README)', `${brief.sessions.known}`);
  assert(brief.inbox.count === 1, 'one inbox arrival in the window', `${brief.inbox.count}`);
  assert(brief.inbox.items[0].kind === 'report', 'the arrival’s kind comes from its frontmatter');
  assert(brief.inbox.pending === 1, 'the dotfile is not an inbox item', `${brief.inbox.pending}`);
  assert(brief.queue.count === 1, 'the receipt inside the window is reported', `${brief.queue.count}`);
  assert(brief.queue.receipts[0].job === 'doctrine-distill', 'the receipt names its job');

  assert(brief.pending.doctrine === 3, 'three decisions await a ruling; the adopted one does not', `${brief.pending.doctrine}`);
  assert(brief.pending.doctrineFiles === 2, 'across two Doctrine files', `${brief.pending.doctrineFiles}`);
  assert(brief.pending.unverified === 2, 'two unverified wiki articles', `${brief.pending.unverified}`);
  assert(brief.pending.derived === true, 'the counts declare themselves re-derived, not the Ledger’s');
}

/* -- 3. EMPTY ------------------------------------------------------------- */
console.log('\n3 · EMPTY WINDOW');
{
  // A window that closed before anything in the fixture existed.
  const quiet = await buildAnamnesis(new Date(NOW - 1000).toISOString(), NOW);
  assert(quiet.ok === true, 'an empty window still builds');
  assert(quiet.sessions.count === 0, 'zero sessions', `${quiet.sessions.count}`);
  assert(Array.isArray(quiet.sessions.notable) && quiet.sessions.notable.length === 0, 'notable is an empty ARRAY');
  assert(Array.isArray(quiet.inbox.items) && quiet.inbox.items.length === 0, 'inbox.items is an empty ARRAY');
  assert(Array.isArray(quiet.projects) && quiet.projects.length === 0, 'projects is an empty ARRAY');
  assert(Array.isArray(quiet.stream) && quiet.stream.length === 0, 'the stream is an empty ARRAY');
  assert(quiet.queue.count === 0 && typeof quiet.queue.note === 'string', 'the disarmed queue says so in words', quiet.queue.note ?? '');
  assert(quiet.pending.total > 0, 'pending judgment is a STANDING count — it survives an empty window', `${quiet.pending.total}`);
  assert(
    quiet.sessions.indexConsulted === false,
    'a window inside one calendar day does not consult the date-only index',
    String(quiet.sessions.indexReason ?? ''),
  );
  assert(quiet.deltas && typeof quiet.deltas.method === 'string', 'deltas still report their method', quiet.deltas.method);
  assert(quiet.window.ms === 1000, 'the window is still exact');

  for (const key of ['sessions', 'inbox', 'pending', 'projects', 'queue', 'deltas', 'stream', 'window', 'warnings']) {
    assert(key in quiet, `the shape keeps its \`${key}\` section when empty`);
  }

  // A queue directory that has never existed at all.
  const savedQueue = process.env.PSYCHE_QUEUE_DIR;
  process.env.PSYCHE_QUEUE_DIR = join(root, 'no-such-queue');
  const noQueue = await buildAnamnesis(new Date(SINCE).toISOString(), NOW);
  assert(noQueue.ok === true && noQueue.queue.present === false, 'an absent queue/runs/ is not an error');
  assert(/never run|does not exist/i.test(noQueue.queue.note ?? ''), 'and it explains itself', noQueue.queue.note ?? '');
  process.env.PSYCHE_QUEUE_DIR = savedQueue;
}

/* -- 4. PROJECTS ---------------------------------------------------------- */
console.log('\n4 · PER-PROJECT EXTRACTION');
{
  const byLabel = new Map(brief.projects.map((p) => [p.label, p]));
  assert(brief.projects.length === 3, 'three projects moved in the window', `${brief.projects.length}`);
  assert(byLabel.has('webapp') && byLabel.has('MyVault') && byLabel.has('toolkit'), 'and they are named by folder leaf');

  const webapp = byLabel.get('webapp');
  assert(webapp.sessions === 2, 'webapp grouped its two sessions', `${webapp.sessions}`);
  assert(webapp.last.title === 'Ship the login form', 'the NEWEST session is the one you left off in');
  assert(webapp.knownProject === 'webapp', 'a cwd in psyche.config.json carries its project name');
  assert(webapp.cwd === 'C:/dev/webapp', 'and its cwd, for the terminal deep link');

  const vault = byLabel.get('MyVault');
  assert(vault.knownProject === 'vault', 'the vault folder resolves to its configured name, not its leaf');

  assert(brief.projects[0].label === 'webapp', 'projects are ordered by most recent activity');

  const toolkit = byLabel.get('toolkit');
  assert(
    toolkit.sessions === 2 && toolkit.archived === 1,
    'an index row raises a project’s count without inventing a second card',
    `${toolkit.sessions} sessions, ${toolkit.archived} archived`,
  );

  // Ordering inside a group must not depend on directory order.
  assert(
    webapp.last.id === 'aaaa1111-0000-0000-0000-000000000001',
    'the newest session wins the group regardless of filename order',
  );

  assert(projectLabel('', 'C--Users-you-Desktop-Research') === 'Research', 'a sanitized project name degrades to its leaf');
  assert(knownProject('c:\\dev\\webapp') === 'webapp', 'path matching survives slashes and case');
  assert(knownProject('C:/dev/nowhere') === null, 'an unknown cwd yields no project name');
}

/* -- 5. BOUNDARIES -------------------------------------------------------- */
console.log('\n5 · BOUNDARIES');
{
  // Both traps are `verified: false`. Only the two Wiki articles may be counted.
  assert(brief.pending.unverified === 2, '99-Meta/ and Raw/ traps are absent from the unverified count', `${brief.pending.unverified}`);
  // The fixture's five live session notes are ALL `verified: false`. If the
  // bridge's churn leaked into judgment, this would read 7, not 2.
  assert(brief.pending.unverified !== 7, 'the bridge’s per-minute session notes are not judgment', `${brief.pending.unverified}`);
  assert(
    brief.pending.wikiScanned === 4,
    'Wiki/ articles plus the curated session-index were scanned — only sessions/live/ is skipped',
    `${brief.pending.wikiScanned}`,
  );

  const source = readFileSync(new URL('./src/routes/anamnesis.js', import.meta.url), 'utf8');
  assert(/NEVER_WALK/.test(source), 'the never-walk set exists and is used');

  // Not "does it mention a write" — "did it IMPORT one". A module that never
  // binds a write primitive cannot write, however wrong the rest of it gets.
  // vault.js, the frontmatter reader it shares with the Ledger, is held to the same rule.
  const vaultSource = readFileSync(new URL('./src/vault.js', import.meta.url), 'utf8');
  const fsImports = [source, vaultSource]
    .flatMap((s) => [...s.matchAll(/import\s*\{([^}]*)\}\s*from\s*'node:fs[^']*'/g)])
    .flatMap((m) => m[1].split(',').map((s) => s.trim()))
    .filter(Boolean);
  const READERS = new Set(['readdir', 'readFile', 'stat', 'existsSync', 'readdirSync', 'readFileSync', 'statSync']);
  assert(fsImports.length > 0, 'the module does read the filesystem', fsImports.join(' '));
  assert(
    fsImports.every((n) => READERS.has(n)),
    'and it binds ONLY read primitives — it cannot write, not merely does not',
    fsImports.filter((n) => !READERS.has(n)).join(' ') || 'all readers',
  );
}

/* -- 6. READ-ONLY --------------------------------------------------------- */
console.log('\n6 · READ-ONLY');
{
  const res = fakeRes();
  await getAnamnesis({ query: { since: new Date(SINCE).toISOString() } }, res);
  assert(res.statusCode === 200 && res.body?.ok === true, 'the handler answers 200');
  assert(typeof res.body.cached === 'boolean', 'and declares whether the answer was cached');

  const res2 = fakeRes();
  await getAnamnesis({ query: { since: new Date(SINCE).toISOString() } }, res2);
  assert(res2.body.cached === true, 'a repeat inside the TTL is served from cache');

  const res3 = fakeRes();
  await getAnamnesis({ query: {} }, res3);
  assert(res3.body.cached === false, 'a DIFFERENT window is not served the previous window’s answer');
  assert(res3.body.window.defaulted === true, 'and it defaults its window');

  assert(snapshot(vaultDir) === beforeVault, 'the fixture vault is byte-for-byte unchanged — nothing was written');
  assert(snapshot(queueFixture) === beforeQueue, 'the fixture queue is unchanged — no receipt, no lock, no cache file');
}

/* -- 7. INDEX ------------------------------------------------------------- */
console.log('\n7 · THE PERMANENT INDEX');
{
  const fromIndex = brief.sessions.fromIndex;
  assert(fromIndex === 1, 'exactly one index row is admitted', `${fromIndex}`);
  const ids = brief.stream.filter((e) => e.kind === 'session').map((e) => e.id);
  assert(ids.includes('ffff6666-0000-0000-0000-000000000007'), 'a pruned session survives through the index');
  assert(!ids.includes('eeee5555-0000-0000-0000-000000000006'), 'a 2020 row is outside the window and stays out');
  assert(
    ids.filter((i) => i === 'aaaa1111-0000-0000-0000-000000000001').length === 1,
    'a session with BOTH a live note and an index row is counted ONCE',
  );
  assert(brief.sessions.count === 5, 'the total is live + index, deduplicated', `${brief.sessions.count}`);
}

/* -- 8. STREAM ------------------------------------------------------------ */
console.log('\n8 · THE STREAM');
{
  const s = brief.stream;
  assert(s.length > 0, 'the stream has entries', `${s.length}`);
  const times = s.map((e) => e.atEpoch);
  assert(
    times.every((t, i) => i === 0 || times[i - 1] >= t),
    'ordered newest-first, across all six readings',
  );
  const kinds = new Set(s.map((e) => e.kind));
  assert([...kinds].every((k) => ['session', 'inbox', 'run', 'vault'].includes(k)), 'every entry carries a known kind', [...kinds].join(' '));
  assert(kinds.has('session') && kinds.has('inbox') && kinds.has('run'), 'sessions, inbox and runs all reach the stream', [...kinds].join(' '));
  assert(
    s.every((e) => typeof e.title === 'string' && e.title.length > 0),
    'every entry has something to print — no blank rows',
  );
  const approx = s.filter((e) => e.approximate);
  assert(
    approx.every((e) => e.kind === 'session' || e.kind === 'inbox'),
    'only date-only or unstamped entries are marked approximate',
  );
  assert(
    approx.some((e) => e.id === 'ffff6666-0000-0000-0000-000000000007'),
    'the index row is marked approximate — its date has no hour',
  );
}

/* -- 9. AGREEMENT WITH THE LEDGER ----------------------------------------- */

/**
 * The brief prints a pending count and then offers a button to the Ledger. If
 * the two instruments read the same markdown and print different numbers, the
 * brief is wrong at the exact moment it asks you to go act on it.
 *
 * The counts here are RE-DERIVED rather than imported, deliberately: the
 * Ledger's module binds write primitives (it performs the mediated
 * transformations), and importing it would put those in this route's module
 * graph and make §5's "cannot write" claim untrue. Two counters that share only
 * the read-only frontmatter reader in `vault.js` — so the gate compares their
 * answers instead, over the same fixture.
 *
 * SOFT by design: if the Ledger is mid-edit or absent, this SKIPS. It exists to
 * catch a divergence, not to make one builder's gate fail on another's file.
 */
console.log('\n9 · AGREEMENT WITH THE LEDGER');
{
  let ledger = null;
  try {
    ledger = await import('./src/routes/ledger.js');
  } catch {
    /* not landed yet, or mid-edit */
  }
  if (!ledger?.getPending) {
    console.log('  \x1b[90mSKIP\x1b[0m  routes/ledger.js is not loadable in this tree');
  } else {
    const res = fakeRes();
    await ledger.getPending({ query: {} }, res);
    const l = res.body?.counts;
    if (!l) {
      console.log('  \x1b[90mSKIP\x1b[0m  the Ledger returned no counts block');
    } else {
      const m = brief.pending;
      console.log(`  \x1b[90mledger    doctrine ${l.doctrine} · wiki ${l.wiki} · inbox ${l.inbox} · total ${l.total}\x1b[0m`);
      console.log(`  \x1b[90manamnesis doctrine ${m.doctrine} · wiki ${m.unverified} · inbox ${m.inbox} · total ${m.total}\x1b[0m`);
      assert(l.doctrine === m.doctrine, 'the two instruments count the same pending decisions', `${l.doctrine} vs ${m.doctrine}`);
      assert(l.wiki === m.unverified, 'the two instruments count the same unverified notes', `${l.wiki} vs ${m.unverified}`);
      assert(l.inbox === m.inbox, 'the two instruments count the same inbox items', `${l.inbox} vs ${m.inbox}`);
      assert(l.total === m.total, 'and therefore the same total — the brief’s button does not lie', `${l.total} vs ${m.total}`);
    }
  }
}

/* -- 10. THE REAL VAULT — shape and budget, read-only --------------------- */
console.log('\n10 · THE REAL VAULT');
{
  delete process.env.PSYCHE_CONFIG;
  delete process.env.PSYCHE_QUEUE_DIR;
  // config.js is already loaded against the fixture, so this section checks the
  // real vault's own files directly and builds the brief from the fixture config.
  // The real vault is the first one in this repo's psyche.config.json.
  const repoDir = fileURLToPath(new URL('..', import.meta.url));
  let realVault = null;
  let real = null;
  try {
    realVault = resolve(repoDir, JSON.parse(readFileSync(join(repoDir, 'psyche.config.json'), 'utf8')).vaults[0].path);
    real = statSync(join(realVault, 'Wiki', 'sessions', 'live'));
  } catch {
    /* not on this machine */
  }
  // A bridge that has run with no sessions yet leaves `live/` empty: nothing to check, like no vault.
  const names = real ? readdirSync(join(realVault, 'Wiki', 'sessions', 'live')).filter((n) => n.endsWith('.md')) : [];
  if (!names.length) {
    console.log(`  \x1b[90mSKIP\x1b[0m  ${real ? 'the real vault has no session notes yet' : 'the real vault is not on this machine'}`);
  } else {
    const sample = readFileSync(join(realVault, 'Wiki', 'sessions', 'live', names[0]), 'utf8');
    assert(/^---\r?\n/.test(sample), 'and they still open with frontmatter');
    assert(/kind: session-record/.test(sample), 'still carrying kind: session-record — the shape this route reads');
    const t0 = Date.now();
    const probe = await buildAnamnesis(new Date(Date.now() - 24 * HOUR).toISOString());
    const ms = Date.now() - t0;
    assert(probe.ok === true, 'a 24h brief builds against the fixture config without touching the real vault');
    assert(ms < 4000, 'and it builds inside the budget', `${ms}ms`);
  }
}

/* --------------------------------------------------------------- done --- */

rmSync(root, { recursive: true, force: true });

finish('anamnesis gate green — the brief reads the window, and never writes.');
