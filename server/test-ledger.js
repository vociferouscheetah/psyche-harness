/**
 * test-ledger.js — the VI · LEDGER gate.
 *
 * The Ledger is the only module in Psyche that writes to the vault's own notes,
 * so this gate asserts the REFUSALS and the BYTE-EXACTNESS, not the features.
 *
 *   1. PARSE      the pending parser against fixture files: doctrine entries and
 *                 their fields, unverified wiki (session records excluded and
 *                 REPORTED), inbox items, Obsidian links named by vault folder.
 *   2. SURGERY    each transformation on a temp copy: byte-identical to the
 *                 original except the one spliced substring — CRLF, BOM, trailing
 *                 whitespace and every sibling entry survive.
 *   3. REFUSAL    pattern absent · pattern ambiguous · path outside the allowlist ·
 *                 Raw/ · traversal · absolute path · protected basename ·
 *                 kind/path mismatch · non-markdown. Nothing is written by any of
 *                 them.
 *   4. LOG        every applied action appends one TSV line to
 *                 99-Meta/logs/ledger.log; a dry run appends nothing.
 *   5. TRASH      an inbox dismiss moves the file and never overwrites.
 *   6. INSTRUMENTS  every counter names its artifact; a missing one reads absent.
 *   7. UNTOUCHED  the REAL vault's Doctrine/ mtimes and sizes are identical
 *                 before and after the whole run.
 *
 * Every write in this file goes to an OS temp directory via PSYCHE_LEDGER_VAULT.
 * Section 7 stats the real vault and never writes it.
 *
 *   node server/test-ledger.js
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { config } from './src/config.js';
import { fakeRes, gate } from './test-lib.js';

const { assert, note, finish } = gate();

/* -- the fixture vault ---------------------------------------------------- */

const FIX = mkdtempSync(join(tmpdir(), 'psyche-ledger-'));
process.env.PSYCHE_LEDGER_VAULT = FIX;

const write = (rel, text) => {
  const abs = join(FIX, ...rel.split('/'));
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, text, 'utf8');
  return abs;
};
const read = (rel) => readFileSync(join(FIX, ...rel.split('/')), 'utf8');
const abs = (rel) => join(FIX, ...rel.split('/'));

/**
 * Deliberately hostile bytes: a BOM, CRLF line endings, a trailing space on one
 * line, three entries of which only the middle two are pending, and a fenced
 * code block containing a `## ` line that is NOT a heading.
 */
const DOCTRINE = [
  '\ufeff---',
  'title: Fixture doctrine',
  'provenance: assisted',
  'verified: false',
  '---',
  '',
  '# Fixture — decision doctrine',
  '',
  '## Already decided last week',
  '',
  '**Decision:** Something that was settled.',
  '',
  '**Status:** adopted (2026-07-01)',
  '',
  '## The first pending entry',
  '',
  '**Decision:** Ship the thing with the receipts attached.',
  'A continuation line that belongs to the decision.',
  '',
  '**Why:** Because the measurement said so, twice. ',
  '',
  '**Receipts:**',
  '- `abc-123` — "the first quote"',
  '- `abc-123` — "the second quote"',
  '- `abc-123` — "the third quote"',
  '',
  '**Status:** adopted-pending',
  '',
  '## The second pending entry',
  '',
  '**Decision:** A different call entirely.',
  '',
  '**Why:** A different reason.',
  '',
  '**Receipts:**',
  '- `def-456` — "only one receipt here"',
  '',
  '```md',
  '## This heading is inside a fence and is not an entry',
  '**Status:** adopted-pending',
  '```',
  '',
  '**Status:** adopted-pending',
  '',
].join('\r\n');

write('Doctrine/fixture.md', DOCTRINE);

// An entry carrying the pending status twice — ambiguous, and must be refused.
write(
  'Doctrine/ambiguous.md',
  ['# Ambiguous', '', '## Двойной', '', '**Status:** adopted-pending', '', '**Status:** adopted-pending', ''].join('\n'),
);

write(
  'Wiki/projects/a-note.md',
  ['---', 'title: A note that needs a human', 'provenance: assisted', 'verified: false', 'updated: 2026-08-01', '---', '', '# A note', '', 'Body text mentioning verified: false in prose, which must NOT be edited.', ''].join('\n'),
);
write(
  'Wiki/projects/already-verified.md',
  ['---', 'title: Done', 'provenance: distilled', 'verified: true', '---', '', '# Done', ''].join('\n'),
);
write(
  'Wiki/no-frontmatter.md',
  ['# No frontmatter here', '', 'verified: false', ''].join('\n'),
);
// The bridge's own state. 3 of them, all unverified — none may reach the queue.
for (const id of ['s1', 's2', 's3']) {
  write(
    `Wiki/sessions/live/${id}.md`,
    ['---', 'title: "(untitled session)"', 'kind: session-record', 'provenance: assisted', 'verified: false', '---', '', '# session', ''].join('\n'),
  );
}

write('+Inbox/a-drop.md', ['---', 'title: A drop', 'provenance: authored', 'verified: false', '---', '', '# The drop heading', '', 'body', ''].join('\n'));
write('+Inbox/b-drop.md', ['# Just a heading, no frontmatter', '', 'body', ''].join('\n'));
write('+Inbox/fleet.base', 'filters:\n  and: []\n');

/* -- the real vault, before anything -------------------------------------- */

const REAL = config.vaults[0]?.path;
const realDoctrineDir = REAL ? join(REAL, 'Doctrine') : null;
const snapshot = () => {
  if (!realDoctrineDir || !existsSync(realDoctrineDir)) return null;
  const out = {};
  for (const n of readdirSync(realDoctrineDir)) {
    const s = statSync(join(realDoctrineDir, n));
    out[n] = `${s.size}:${s.mtimeMs}`;
  }
  return out;
};
const realBefore = snapshot();
// The real ledger log exists once you have ruled; the run must leave it exactly as it found it.
const realLogPath = REAL ? join(REAL, '99-Meta', 'logs', 'ledger.log') : null;
const logStamp = () => (realLogPath && existsSync(realLogPath) ? `${statSync(realLogPath).size}:${statSync(realLogPath).mtimeMs}` : 'absent');
const realLogBefore = logStamp();

const L = await import('./src/routes/ledger.js');

console.log('\n\x1b[1mVI · THE LEDGER — the write-contract gate\x1b[0m\n');
console.log(`\x1b[90mfixture vault: ${FIX}\x1b[0m\n`);

/* -- 1. PARSE -------------------------------------------------------------- */
console.log('1 · PARSE');

const pendRes = fakeRes();
L.getPending({}, pendRes);
const P = pendRes.body;

assert(pendRes.statusCode === 200 && P?.ok === true, 'pending endpoint answers 200', String(P?.error ?? ''));
assert(P.counts.doctrine === 3, 'three pending doctrine entries', `got ${P.counts.doctrine}`);

const first = P.doctrine.items.find((e) => e.entry === 'The first pending entry');
assert(Boolean(first), 'the first pending entry is found by heading');
assert(
  first?.decision === 'Ship the thing with the receipts attached. A continuation line that belongs to the decision.',
  'the Decision field joins its continuation line',
  first?.decision,
);
assert(first?.why === 'Because the measurement said so, twice.', 'the Why field trims its trailing space', first?.why);
assert(first?.receipts === 3, 'receipts are counted from the dash list', `got ${first?.receipts}`);
assert(first?.file === 'Doctrine/fixture.md', 'the entry carries its file', first?.file);
assert(typeof first?.line === 'number' && first.line > 0, 'the entry carries a line number', String(first?.line));
assert(
  first?.obsidian?.startsWith(`obsidian://open?vault=${encodeURIComponent(basename(FIX))}&file=`),
  'the Obsidian link names the vault by its folder, the name Obsidian keys it by',
  first?.obsidian,
);
assert(
  P.doctrine.items.every((e) => !e.entry.startsWith('This heading is inside a fence')),
  'a `## ` line inside a fenced block is not an entry',
);
assert(P.doctrine.totals.adopted === 1, 'the already-decided entry counts as adopted', String(P.doctrine.totals.adopted));

assert(P.counts.wiki === 1, 'one unverified wiki note (session records excluded)', `got ${P.counts.wiki}`);
assert(P.wiki.items[0]?.file === 'Wiki/projects/a-note.md', 'the right wiki note is queued', P.wiki.items[0]?.file);
assert(P.wiki.excluded.sessionRecords === 3, 'the excluded session records are REPORTED, not dropped silently', String(P.wiki.excluded.sessionRecords));
assert(P.wiki.excluded.unstamped === 1, 'a note with no `verified:` key is unstamped, not unverified — and is reported', String(P.wiki.excluded.unstamped));
assert(
  P.wiki.items.every((i) => i.file !== 'Wiki/no-frontmatter.md'),
  'no card is queued whose keystroke would be guaranteed to refuse',
);
assert(typeof P.wiki.excluded.why === 'string' && P.wiki.excluded.why.length > 20, 'the exclusion carries its reason');

assert(P.counts.inbox === 2, 'two inbox items; fleet.base is not one', `got ${P.counts.inbox}`);
assert(
  P.inbox.items.some((i) => i.heading === 'The drop heading'),
  'an inbox item reports its first heading',
);
assert(
  P.inbox.items.every((i) => i.file.startsWith('+Inbox/') && i.file.endsWith('.md')),
  'every inbox item is a markdown file under +Inbox/',
);

/* -- 2. SURGERY ------------------------------------------------------------ */
console.log('\n2 · SURGERY — byte-exact except the one line');

const before = read('Doctrine/fixture.md');

// 2a. adopt the SECOND pending entry — the first must not move.
let res = fakeRes();
L.postAct(
  { body: { kind: 'doctrine', file: 'Doctrine/fixture.md', entry: 'The second pending entry', action: 'adopt' } },
  res,
);
assert(res.body?.ok === true && res.body?.wrote === true, 'doctrine adopt writes', String(res.body?.error ?? ''));

const afterAdopt = read('Doctrine/fixture.md');
const today = new Date();
const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const adoptedLine = `**Status:** adopted (${stamp})`;

// The expected file is the original with the LAST occurrence replaced — the
// second entry's status is the final one in the file.
const lastAt = before.lastIndexOf(L.PENDING_STATUS);
const expectAdopt = before.slice(0, lastAt) + adoptedLine + before.slice(lastAt + L.PENDING_STATUS.length);
assert(afterAdopt === expectAdopt, 'the file is byte-identical except that one substring');
assert(afterAdopt.startsWith('\ufeff'), 'the BOM survives');
assert(afterAdopt.split('\r\n').length === before.split('\r\n').length, 'CRLF line endings survive', `${afterAdopt.split('\r\n').length} vs ${before.split('\r\n').length}`);
assert(afterAdopt.includes('**Why:** Because the measurement said so, twice. \r\n'), 'the trailing space on the Why line survives');
assert(
  L.countOccurrences(afterAdopt, L.PENDING_STATUS) === 2,
  'the first entry and the fenced block are untouched',
  `${L.countOccurrences(afterAdopt, L.PENDING_STATUS)} pending strings remain`,
);
assert(afterAdopt.includes(adoptedLine), 'the adopted stamp carries the date', adoptedLine);

// 2b. strike the FIRST pending entry.
res = fakeRes();
L.postAct(
  { body: { kind: 'doctrine', file: 'Doctrine/fixture.md', entry: 'The first pending entry', action: 'strike' } },
  res,
);
const afterStrike = read('Doctrine/fixture.md');
assert(res.body?.ok === true && res.body?.wrote === true, 'doctrine strike writes', String(res.body?.error ?? ''));
assert(afterStrike.includes(`**Status:** struck (${stamp})`), 'the struck stamp is written');
assert(
  L.countOccurrences(afterStrike, L.PENDING_STATUS) === 1,
  'only the fenced-block string is left',
  `${L.countOccurrences(afterStrike, L.PENDING_STATUS)} remain`,
);
assert(
  afterStrike === afterAdopt.replace(L.PENDING_STATUS, `**Status:** struck (${stamp})`),
  'strike changed exactly one substring and nothing else',
);

// 2c. wiki verify — frontmatter only.
const wikiBefore = read('Wiki/projects/a-note.md');
res = fakeRes();
L.postAct({ body: { kind: 'wiki', file: 'Wiki/projects/a-note.md', action: 'verify' } }, res);
const wikiAfter = read('Wiki/projects/a-note.md');
assert(res.body?.ok === true && res.body?.wrote === true, 'wiki verify writes', String(res.body?.error ?? ''));
assert(wikiAfter === wikiBefore.replace('verified: false', 'verified: true'), 'exactly the frontmatter token flipped');
assert(
  wikiAfter.includes('Body text mentioning verified: false in prose'),
  'the same string in the BODY is not touched — the edit is scoped to the frontmatter',
);
assert(wikiAfter.length === wikiBefore.length - 1, 'the file is one byte shorter, and that is the whole change', `${wikiBefore.length} → ${wikiAfter.length}`);

// 2d. dry run writes nothing and returns the diff.
const dryBefore = read('Doctrine/fixture.md');
res = fakeRes();
L.postAct(
  { body: { kind: 'doctrine', file: 'Doctrine/ambiguous.md', entry: 'Двойной', action: 'adopt', dryRun: true } },
  res,
);
assert(res.body?.ok === false, 'a dry run on an ambiguous entry is refused before it can preview a guess');

res = fakeRes();
write('Doctrine/dry.md', ['# Dry', '', '## A dry entry', '', '**Status:** adopted-pending', ''].join('\n'));
const dryFileBefore = read('Doctrine/dry.md');
L.postAct(
  { body: { kind: 'doctrine', file: 'Doctrine/dry.md', entry: 'A dry entry', action: 'adopt', dryRun: true } },
  res,
);
assert(res.body?.ok === true && res.body?.wrote === false, 'a dry run reports ok and wrote:false');
assert(read('Doctrine/dry.md') === dryFileBefore, 'a dry run changes no byte on disk');
assert(res.body?.diff?.before === L.PENDING_STATUS, 'the diff names the exact string being replaced', res.body?.diff?.before);
assert(res.body?.diff?.after === adoptedLine, 'the diff names the exact replacement', res.body?.diff?.after);
assert(Array.isArray(res.body?.diff?.hunk) && res.body.diff.hunk.some((h) => h.sign === '-') && res.body.diff.hunk.some((h) => h.sign === '+'), 'the diff carries a -/+ hunk');
assert(read('Doctrine/fixture.md') === dryBefore, 'and no other file moved either');

/* -- 3. REFUSAL ------------------------------------------------------------ */
console.log('\n3 · REFUSAL');

// An entry whose ONLY pending status is inside a fence has nothing to adopt:
// the example is illustration, and editing it would corrupt the example.
write(
  'Doctrine/fenced-only.md',
  ['# Fenced', '', '## Only a fenced status', '', '**Decision:** How to write one.', '', '```md', '**Status:** adopted-pending', '```', '', '**Status:** adopted (2026-07-04)', ''].join('\n'),
);

const refusals = [
  ['pattern absent', { kind: 'doctrine', file: 'Doctrine/fixture.md', entry: 'Already decided last week', action: 'adopt' }, 'pattern-absent'],
  ['pattern ambiguous', { kind: 'doctrine', file: 'Doctrine/ambiguous.md', entry: 'Двойной', action: 'adopt' }, 'pattern-ambiguous'],
  ['entry not found', { kind: 'doctrine', file: 'Doctrine/fixture.md', entry: 'No such entry', action: 'adopt' }, 'entry-not-found'],
  ['wiki with no frontmatter', { kind: 'wiki', file: 'Wiki/no-frontmatter.md', action: 'verify' }, 'no-frontmatter'],
  ['wiki already verified', { kind: 'wiki', file: 'Wiki/projects/already-verified.md', action: 'verify' }, 'pattern-absent'],
  ['Raw/ is not a door', { kind: 'wiki', file: 'Raw/sources/a-source.json', action: 'verify' }, 'not-in-allowlist'],
  // The allowlist fires before the protected-name check, so a protected name
  // outside the doors is refused for the stronger reason: 99-Meta is not a door.
  ['99-Meta is not a door', { kind: 'wiki', file: '99-Meta/_index.md', action: 'verify' }, 'not-in-allowlist'],
  ['a fenced status line is not a second decision', { kind: 'doctrine', file: 'Doctrine/fenced-only.md', entry: 'Only a fenced status', action: 'adopt' }, 'pattern-absent'],
  ['AGENTS.md is protected', { kind: 'wiki', file: 'Wiki/AGENTS.md', action: 'verify' }, 'protected-file'],
  ['CLAUDE.md is protected', { kind: 'wiki', file: 'Wiki/CLAUDE.md', action: 'verify' }, 'protected-file'],
  ['traversal', { kind: 'wiki', file: 'Wiki/../../evil.md', action: 'verify' }, 'traversal'],
  ['absolute path', { kind: 'wiki', file: 'C:/Windows/System32/drivers/etc/hosts', action: 'verify' }, 'absolute-path'],
  ['UNC path', { kind: 'wiki', file: '\\\\server\\share\\note.md', action: 'verify' }, 'absolute-path'],
  ['not markdown', { kind: 'inbox', file: '+Inbox/fleet.base', action: 'dismiss' }, 'not-markdown'],
  ['kind/path mismatch', { kind: 'wiki', file: 'Doctrine/fixture.md', action: 'verify' }, 'kind-path-mismatch'],
  ['unknown kind', { kind: 'raw', file: 'Wiki/projects/a-note.md', action: 'verify' }, 'unknown-kind'],
  ['unknown action', { kind: 'wiki', file: 'Wiki/projects/a-note.md', action: 'delete' }, 'unknown-action'],
  ['no path', { kind: 'wiki', action: 'verify' }, 'no-path'],
];

const stateBefore = readdirSync(join(FIX, 'Doctrine')).map((n) => `${n}:${statSync(join(FIX, 'Doctrine', n)).mtimeMs}:${statSync(join(FIX, 'Doctrine', n)).size}`).join('|');

for (const [name, body, code] of refusals) {
  const r = fakeRes();
  L.postAct({ body }, r);
  assert(
    r.body?.ok === false && r.body?.refused === code && r.body?.wrote === false,
    `refused: ${name}`,
    `expected ${code}, got ${r.body?.refused ?? r.statusCode} — ${r.body?.error ?? ''}`,
  );
}

const stateAfter = readdirSync(join(FIX, 'Doctrine')).map((n) => `${n}:${statSync(join(FIX, 'Doctrine', n)).mtimeMs}:${statSync(join(FIX, 'Doctrine', n)).size}`).join('|');
assert(stateBefore === stateAfter, 'not one refused call touched a file');
assert(!existsSync(join(FIX, '..', 'evil.md')), 'the traversal target was never created');

/* -- 4. LOG ---------------------------------------------------------------- */
console.log('\n4 · LEDGER LOG');

const logPath = abs('99-Meta/logs/ledger.log');
assert(existsSync(logPath), 'the ledger log exists after the first action');
const logText = readFileSync(logPath, 'utf8');
const logRows = logText.split('\n').filter((l) => l.trim() !== '');
assert(logRows.length === 3, 'three applied actions, three lines — the dry run and the refusals wrote none', `got ${logRows.length}`);

const cols = logRows[0].split('\t');
assert(cols.length === 5, 'a log line is 5 tab-separated fields', `got ${cols.length}`);
assert(!Number.isNaN(Date.parse(cols[0])), 'field 1 is an ISO timestamp', cols[0]);
assert(cols[1] === 'doctrine.adopt', 'field 2 is the action', cols[1]);
assert(cols[2] === 'Doctrine/fixture.md', 'field 3 is the file', cols[2]);
assert(cols[3] === 'The second pending entry', 'field 4 is the entry', cols[3]);
assert(logRows[1].split('\t')[1] === 'doctrine.strike', 'the strike is logged', logRows[1].split('\t')[1]);
assert(logRows[2].split('\t')[1] === 'wiki.verify', 'the verify is logged', logRows[2].split('\t')[1]);
assert(
  L.logLine({ at: 'X', action: 'a', file: 'b', entry: 'has\ta tab\nand a newline', detail: '' }).split('\t').length === 5,
  'tabs and newlines inside an entry heading cannot forge a log line',
);

/* -- 5. TRASH -------------------------------------------------------------- */
console.log('\n5 · TRASH');

res = fakeRes();
L.postAct({ body: { kind: 'inbox', file: '+Inbox/a-drop.md', action: 'dismiss', dryRun: true } }, res);
assert(res.body?.ok === true && res.body?.wrote === false, 'a dismiss dry run writes nothing');
assert(res.body?.to === '.trash/a-drop.md', 'the dry run names the destination', String(res.body?.to));
assert(existsSync(abs('+Inbox/a-drop.md')), 'and the file is still in the inbox');

res = fakeRes();
L.postAct({ body: { kind: 'inbox', file: '+Inbox/a-drop.md', action: 'dismiss' } }, res);
assert(res.body?.wrote === true, 'dismiss moves the file', String(res.body?.error ?? ''));
assert(!existsSync(abs('+Inbox/a-drop.md')), 'the file left the inbox');
assert(existsSync(abs('.trash/a-drop.md')), 'the file landed in .trash');

// A second file of the same name must not clobber the first.
write('+Inbox/a-drop.md', 'second one, different bytes\n');
res = fakeRes();
L.postAct({ body: { kind: 'inbox', file: '+Inbox/a-drop.md', action: 'dismiss' } }, res);
assert(res.body?.to === '.trash/a-drop-2.md', 'a name collision takes the next free suffix', String(res.body?.to));
assert(read('.trash/a-drop.md').includes('The drop heading'), 'the first trashed file is untouched');
assert(read('.trash/a-drop-2.md') === 'second one, different bytes\n', 'the second is beside it, intact');

const finalLog = readFileSync(logPath, 'utf8').split('\n').filter((l) => l.trim() !== '');
assert(finalLog.length === 5, 'both dismissals are logged; the dry run is not', `got ${finalLog.length}`);
assert(finalLog[4].split('\t')[4] === '→ .trash/a-drop-2.md', 'the log records where it went', finalLog[4].split('\t')[4]);

/* -- 6. INSTRUMENTS -------------------------------------------------------- */
console.log('\n6 · INSTRUMENTS');

const instRes = fakeRes();
L.getInstruments({}, instRes);
const I = instRes.body;
assert(I?.ok === true, 'instruments answers ok', String(I?.error ?? ''));
assert(I.counters.every((c) => typeof c.source === 'string' && c.source.length > 0), 'every counter names the artifact it was read from');
const missing = I.counters.find((c) => c.id === 'autocommit');
assert(missing?.present === false && missing?.v === null, 'an artifact this machine lacks reports absent, not zero', JSON.stringify(missing));
// The kit's autocommit scripts append `<date> <time> committed`; PowerShell's utf8 opens the file with a BOM.
write('99-Meta/logs/autocommit.log', '\ufeff2026-08-01 03:30 committed\r\n2026-08-02 03:30 committed\r\n');
const autoRes = fakeRes();
L.getInstruments({}, autoRes);
const auto = autoRes.body.counters.find((c) => c.id === 'autocommit');
assert(auto?.present === true && auto.v === 2 && auto.note === '2026-08-02 03:30', 'autocommit counts its logged commits and notes the last stamp', JSON.stringify(auto));
assert(L.countLogTypes('## [2026-08-03] ingest | x\n## [2026-08-03] ingest | y\n## [2026-08-03] lint | z\n').ingest === 2, 'Wiki/log.md types are counted by kind');

/* -- 7. THE REAL VAULT ----------------------------------------------------- */
console.log('\n7 · THE REAL VAULT');

const realAfter = snapshot();
if (realBefore === null) {
  note('7. the real vault', 'skipped — no real vault on this machine, nothing to protect');
} else {
  assert(
    JSON.stringify(realBefore) === JSON.stringify(realAfter),
    'every Doctrine/*.md in the real vault is byte-identical: same size, same mtime',
  );
  assert(logStamp() === realLogBefore, 'the real ledger log is exactly as this run found it', realLogBefore);
}

/* -- done ------------------------------------------------------------------ */

try {
  rmSync(FIX, { recursive: true, force: true });
} catch {
  /* a temp dir that survives is not a test failure */
}

finish('ledger gate green — every ruling is one exact edit, logged first.');
