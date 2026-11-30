/**
 * ledger.js — VI · THE LEDGER. The human-decision instrument.
 *
 *   GET  /api/ledger/pending      everything awaiting a human decision
 *   POST /api/ledger/act          the ONLY mutations Psyche performs on the vault
 *   GET  /api/ledger/instruments   counters derived from artifacts that already exist
 *
 * THE WRITE CONTRACT allows three doors into the vault: inbox drops, the
 * bridge's session notes, and the owner's hand through a UI. This module is
 * door 3, and door 3 is *narrow on purpose*: two surgical string
 * transformations plus a move to `.trash/`. Everything in this file is written
 * so that the refusals are mechanical rather than intentional:
 *
 *   1. PATH ALLOWLIST. A target must be a `.md` file whose first path segment is
 *      `Doctrine`, `Wiki` or `+Inbox`, with no `..`, no absolute path, no UNC,
 *      and a resolved path that is still under the vault root. The basenames in
 *      `PROTECTED_NAMES` are refused wherever they appear. `Raw/` is unreachable —
 *      not because it is checked for, but because it is not on the list.
 *   2. EXACT-STRING SURGERY. Every edit locates ONE literal occurrence inside a
 *      scoped region and splices it by byte offset. Zero matches or two matches
 *      is a refusal, never a guess. The file is byte-identical everywhere else:
 *      line endings, BOM, trailing whitespace and the other entries all survive
 *      because they are never re-serialized.
 *   3. DRY RUN FIRST. `dryRun: true` returns the diff and writes nothing. The UI
 *      shows that diff inline and requires a second keystroke before the real
 *      call. There is no code path that mutates without producing the diff.
 *   4. LOGGED, OR NOT DONE. `99-Meta/logs/ledger.log` is opened for append and
 *      proved writable BEFORE the mutation. If the log cannot be written the
 *      action is refused, so an unlogged write is not reachable.
 *
 * Nothing here shells out, and nothing here composes prose. The Ledger writes
 * four fixed strings and moves files; every other byte in the vault it only reads.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { config } from '../config.js';
import { obsidianUri, readFrontmatter } from '../vault.js';

/* ------------------------------------------------------------------ paths -- */

function vaultCfg() {
  return config.vaults[0];
}

/**
 * Test seam. `PSYCHE_LEDGER_VAULT` points the whole module at a fixture vault
 * the gate owns and may write to. Nothing else may set it; in production it is
 * unset and every path below resolves under the configured vault's root.
 */
export function vaultRoot() {
  return process.env.PSYCHE_LEDGER_VAULT
    ? resolve(process.env.PSYCHE_LEDGER_VAULT)
    : resolve(vaultCfg().path);
}

/** The three doors. A path whose first segment is not one of these is refused. */
export const ALLOWED_ROOTS = ['Doctrine', 'Wiki', '+Inbox'];

/** Refused by basename, at any depth, on top of the allowlist. */
export const PROTECTED_NAMES = new Set(['CLAUDE.md', 'AGENTS.md', '_index.md']);

const TRASH_REL = '.trash';
const LOG_REL = '99-Meta/logs/ledger.log';

const slash = (p) => String(p).replace(/\\/g, '/');

/**
 * Resolve a vault-relative path, or refuse with a reason. This is the only
 * function in the module that turns caller input into a filesystem path — every
 * write goes through it, so the allowlist has exactly one place to be wrong.
 */
export function resolveTarget(rel) {
  if (typeof rel !== 'string' || rel.trim() === '') {
    return { ok: false, refused: 'no-path', error: 'file is required' };
  }
  const raw = rel.trim();
  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
    return { ok: false, refused: 'absolute-path', error: `not a vault-relative path: ${raw}` };
  }
  if (raw.includes('\0')) {
    return { ok: false, refused: 'bad-path', error: 'path contains a null byte' };
  }

  const parts = slash(raw).split('/').filter((s) => s !== '');
  if (parts.some((s) => s === '.' || s === '..')) {
    return { ok: false, refused: 'traversal', error: `path segments '.' and '..' are refused: ${raw}` };
  }
  if (parts.length < 2) {
    return { ok: false, refused: 'not-in-allowlist', error: `a bare vault-root file is not a ledger target: ${raw}` };
  }
  if (!ALLOWED_ROOTS.includes(parts[0])) {
    return {
      ok: false,
      refused: 'not-in-allowlist',
      error: `${parts[0]}/ is not a ledger door — allowed: ${ALLOWED_ROOTS.join(', ')}`,
    };
  }
  const name = parts[parts.length - 1];
  if (PROTECTED_NAMES.has(name)) {
    return { ok: false, refused: 'protected-file', error: `${name} is never written by Psyche` };
  }
  if (!/\.md$/i.test(name)) {
    return { ok: false, refused: 'not-markdown', error: `not a markdown file: ${name}` };
  }

  const root = vaultRoot();
  const abs = resolve(root, ...parts);
  // Belt and braces: the segment checks above already make this unreachable, and
  // it stays because a resolved path escaping the root must never be writable.
  if (abs !== root && !abs.startsWith(root + sep)) {
    return { ok: false, refused: 'outside-vault', error: `resolves outside the vault: ${abs}` };
  }

  return { ok: true, abs, rel: parts.join('/'), root: parts[0], name };
}

/* ------------------------------------------------------------------- text -- */

/**
 * Lines with their byte offsets, line endings preserved. Every parser here works
 * off this so an edit can be spliced back by offset instead of by re-joining —
 * a re-join normalises CRLF and would rewrite the whole file to change one line.
 */
export function scanLines(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let j = text.indexOf('\n', i);
    j = j < 0 ? text.length : j + 1;
    out.push({ start: i, end: j, text: text.slice(i, j).replace(/\r?\n$/, '') });
    i = j;
  }
  return out;
}

/** Count literal occurrences of `needle` in `hay`. No regex, no escaping bugs. */
export function countOccurrences(hay, needle) {
  if (needle === '') return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i >= 0) {
    n += 1;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* -------------------------------------------------------------- doctrine -- */

/** The exact string a pending doctrine entry carries. Nothing else is a match. */
export const PENDING_STATUS = '**Status:** adopted-pending';

/** What `adopt` and `strike` write: the verdict and the date of the action. */
export function statusLine(action, date) {
  if (action === 'adopt') return `**Status:** adopted (${date})`;
  if (action === 'strike') return `**Status:** struck (${date})`;
  throw new Error(`unknown doctrine action: ${action}`);
}

function classifyStatus(value) {
  const v = String(value || '').trim();
  if (v.startsWith('adopted-pending')) return 'pending';
  if (v.startsWith('adopted')) return 'adopted';
  if (v.startsWith('struck')) return 'struck';
  return v ? 'other' : 'none';
}

/**
 * Split a doctrine file into its `## ` entries and read the four fields each one
 * carries. Fenced code is skipped so a `##` inside a block is not a heading, and
 * `###` is not an entry — `/^##\s+\S/` needs whitespace where `###` has a hash.
 *
 * Offsets are absolute into `text`, which is what makes the edit surgical.
 */
export function parseDoctrineFile(rel, text) {
  const lines = scanLines(text);
  const entries = [];
  let fenced = false;
  let cur = null;

  const close = (end) => {
    if (cur) {
      cur.end = end;
      entries.push(cur);
      cur = null;
    }
  };

  for (let n = 0; n < lines.length; n += 1) {
    const ln = lines[n];
    if (/^\s{0,3}(```|~~~)/.test(ln.text)) fenced = !fenced;
    if (!fenced && /^##\s+\S/.test(ln.text)) {
      close(ln.start);
      cur = {
        file: rel,
        heading: ln.text.replace(/^##\s+/, '').trim(),
        line: n + 1,
        start: ln.start,
        end: text.length,
        body: [],
      };
      continue;
    }
    if (cur) cur.body.push({ n, fenced, ...ln });
  }
  close(text.length);

  return entries.map((e) => {
    let decision = '';
    let why = '';
    let receipts = 0;
    let status = '';
    let statusLineNo = null;
    let collecting = null;

    /**
     * Where the pending status physically lives, EXCLUDING fenced code. A
     * doctrine entry that quotes `**Status:** adopted-pending` inside a
     * markdown example is not carrying a second decision, and an edit aimed at
     * the quote would corrupt the example. Fenced lines are not candidates.
     */
    const pendingOffsets = [];

    // Prose only. A ``` block inside an entry is illustration, not structure.
    const prose = e.body.filter((ln) => !ln.fenced);

    for (const ln of prose) {
      if (!/^\*\*Status:\*\*\s*adopted-pending\s*$/.test(ln.text)) continue;
      // The regex tolerates odd spacing so the READING is generous; the offset
      // only exists if the exact literal is there, so the WRITE stays surgical.
      // A `**Status:**  adopted-pending` with two spaces reads as pending and
      // refuses to be edited, which is the correct end of that ambiguity.
      const col = ln.text.indexOf(PENDING_STATUS);
      if (col >= 0) pendingOffsets.push(ln.start + col);
    }

    for (const ln of prose) {
      const field = /^\*\*(Decision|Why|Receipts|Status):\*\*\s*(.*)$/.exec(ln.text);
      if (field) {
        const [, key, rest] = field;
        collecting = key === 'Decision' || key === 'Why' ? key : null;
        if (key === 'Decision') decision = rest.trim();
        else if (key === 'Why') why = rest.trim();
        else if (key === 'Status') {
          status = rest.trim();
          statusLineNo = ln.n + 1;
        }
        continue;
      }
      if (/^\s*[-*]\s+\S/.test(ln.text)) {
        // A dash list directly under **Receipts:** is the receipt list; a dash
        // list anywhere else in the entry is prose and is not counted.
        if (collecting === null && receiptsOpen(prose, ln.n)) receipts += 1;
        continue;
      }
      if (ln.text.trim() === '') {
        collecting = null;
        continue;
      }
      if (collecting === 'Decision') decision = `${decision} ${ln.text.trim()}`.trim();
      else if (collecting === 'Why') why = `${why} ${ln.text.trim()}`.trim();
    }

    const kind = classifyStatus(status);
    return {
      file: e.file,
      entry: e.heading,
      line: e.line,
      start: e.start,
      end: e.end,
      decision,
      why,
      receipts,
      status,
      statusKind: kind,
      statusLine: statusLineNo,
      pendingOffsets,
      pending: kind === 'pending' && status === 'adopted-pending',
      anchor: e.heading,
      obsidian: obsidianUri(vaultRoot(), e.file, e.heading),
    };
  });
}

/** True when the nearest `**Key:**` line above `n` is `**Receipts:**`. */
function receiptsOpen(body, n) {
  for (let i = body.length - 1; i >= 0; i -= 1) {
    const ln = body[i];
    if (ln.n >= n) continue;
    const field = /^\*\*(Decision|Why|Receipts|Status):\*\*/.exec(ln.text);
    if (field) return field[1] === 'Receipts';
    if (ln.text.trim() === '') return false;
  }
  return false;
}

function readDoctrine() {
  const dir = join(vaultRoot(), 'Doctrine');
  const out = { entries: [], files: [], missing: !existsSync(dir) };
  if (out.missing) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue;
    const rel = `Doctrine/${name}`;
    let text;
    let st;
    try {
      text = readFileSync(join(dir, name), 'utf8');
      st = statSync(join(dir, name));
    } catch {
      continue;
    }
    out.files.push(rel);
    out.entries.push(...parseDoctrineFile(rel, text).map((e) => ({ ...e, mtimeMs: st.mtimeMs })));
  }
  return out;
}

/* ------------------------------------------------------------------- wiki -- */

const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules']);

function walkMarkdown(dir, rel, out, depth = 0) {
  if (depth > 8) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walkMarkdown(join(dir, e.name), childRel, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(childRel);
  }
  return out;
}

/**
 * `Wiki/**\/*.md` with `verified: false`.
 *
 * `Wiki/sessions/live/*` is EXCLUDED and the exclusion is reported rather than
 * silent. Those files are the bridge's own state (door 2 of the write contract,
 * `kind: session-record`) — the bridge rewrites them on every poll, so a human
 * verification stamped on one would be erased by the next tick and would have
 * asserted nothing in the meantime. They also outnumber the notes this queue
 * exists for (89 to 21 on a working vault).
 */
export function readWiki() {
  const dir = join(vaultRoot(), 'Wiki');
  if (!existsSync(dir)) return { items: [], total: 0, verified: 0, excluded: { sessionRecords: 0 }, missing: true };

  const files = walkMarkdown(dir, 'Wiki', []);
  const items = [];
  let verified = 0;
  let sessionRecords = 0;
  let unstamped = 0;

  for (const rel of files) {
    let text = '';
    let mtime = null;
    try {
      const abs = join(vaultRoot(), rel);
      text = readFileSync(abs, 'utf8');
      mtime = statSync(abs).mtime.toISOString();
    } catch {
      continue;
    }
    const { front } = readFrontmatter(text);
    const stamp = String(front.verified ?? '').trim();
    const isVerified = stamp === 'true';
    if (isVerified) verified += 1;

    const live = rel.startsWith('Wiki/sessions/live/') || front.kind === 'session-record';
    if (live) {
      if (!isVerified) sessionRecords += 1;
      continue;
    }
    // ONLY an explicit `verified: false` is a queue item. A note carrying no
    // `verified` key is not an unverified note — it is an unstamped one, and the
    // verify transformation has nothing to splice in it. Queueing it would put a
    // card in front of you whose keystroke is guaranteed to refuse.
    if (stamp !== 'false') {
      if (!isVerified) unstamped += 1;
      continue;
    }

    const folder = rel.split('/').slice(0, -1).join('/');
    items.push({
      kind: 'wiki',
      file: rel,
      title: front.title || basename(rel, '.md'),
      folder,
      provenance: front.provenance || '',
      updated: front.updated || '',
      disputed: front.disputed || '',
      /* MAJOR = a session found a verified note wrong and said so (a dispute,
         never a silent edit). An assisted note merely waiting to be used is
         minor: it becomes verified when it is used, and the docket does not
         need you to pre-approve reading material. */
      major: Boolean(front.disputed),
      mtime,
      obsidian: obsidianUri(vaultRoot(), rel),
    });
  }

  items.sort((a, b) => a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title));
  return {
    items,
    total: files.length,
    verified,
    excluded: {
      sessionRecords,
      unstamped,
      why: 'Wiki/sessions/live/* is the bridge\'s own state (write-contract door 2); it is rewritten on every poll, so a verification stamped on one would not survive the next tick. `unstamped` notes carry no verified: key at all — there is nothing for the verify transformation to splice.',
    },
    missing: false,
  };
}

/* ------------------------------------------------------------------ inbox -- */

/**
 * `+Inbox/*.md`. `fleet.base` is a Bases view the bridge owns, not an item
 * awaiting judgment, and it is not markdown — the `.md` filter is what excludes
 * it, so the rule needs no special case.
 */
export function readInbox(now = Date.now()) {
  const dir = join(vaultRoot(), '+Inbox');
  if (!existsSync(dir)) return { items: [], missing: true };
  const items = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || !name.endsWith('.md')) continue;
    const abs = join(dir, name);
    let text = '';
    let st = null;
    try {
      text = readFileSync(abs, 'utf8');
      st = statSync(abs);
    } catch {
      continue;
    }
    const { front, end } = readFrontmatter(text);
    const bodyLines = scanLines(text.slice(end));
    const heading =
      bodyLines.find((l) => /^#{1,3}\s+\S/.test(l.text))?.text.replace(/^#{1,3}\s+/, '').trim() ||
      bodyLines.find((l) => l.text.trim() !== '')?.text.trim() ||
      '';
    items.push({
      kind: 'inbox',
      file: `+Inbox/${name}`,
      name,
      title: front.title || heading || name.replace(/\.md$/, ''),
      heading,
      provenance: front.provenance || '',
      date: front.date || '',
      /* MAJOR = a dispute (a verified note contradicted, you adjudicate), an
         explicit `escalate: true`, or your OWN words (`provenance: authored`,
         e.g. a transcription) waiting to be filed. Harvest reports, digests and
         research plans are minor: the inbox trends to empty in Obsidian, at
         leisure, and never needed a keystroke here. */
      major:
        /^dispute[-_]/i.test(name) ||
        /^(true|yes)$/i.test(String(front.escalate ?? '')) ||
        front.provenance === 'authored',
      mtime: st.mtime.toISOString(),
      ageMs: Math.max(0, now - st.mtimeMs),
      bytes: st.size,
      obsidian: obsidianUri(vaultRoot(), `+Inbox/${name}`),
    });
  }
  items.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return { items, missing: false };
}

/* -------------------------------------------------------------------- log -- */

function logFile() {
  return join(vaultRoot(), '99-Meta', 'logs', 'ledger.log');
}

/**
 * Prove the ledger log is writable BEFORE anything is mutated. An action whose
 * receipt cannot be written is refused — that is what makes "every action is
 * logged" a property of the system rather than a promise about it.
 */
function ensureLogWritable() {
  const file = logFile();
  try {
    mkdirSync(join(vaultRoot(), '99-Meta', 'logs'), { recursive: true });
    appendFileSync(file, '');
    return { ok: true, file };
  } catch (err) {
    return { ok: false, file, error: String(err?.message || err) };
  }
}

/** One TSV line per action. Tabs, because an entry heading contains everything else. */
export function logLine({ at, action, file, entry, detail }) {
  const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  return [at, clean(action), clean(file), clean(entry) || '—', clean(detail) || '—'].join('\t');
}

function appendLog(record) {
  appendFileSync(logFile(), `${logLine(record)}\n`, 'utf8');
}

export function readLedgerLog(limit = 12) {
  const file = logFile();
  if (!existsSync(file)) return { present: false, count: 0, recent: [] };
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { present: false, count: 0, recent: [] };
  }
  const rows = text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const cols = l.split('\t');
      return { at: cols[0], action: cols[1], file: cols[2], entry: cols[3], detail: cols[4] };
    });
  return { present: true, count: rows.length, recent: rows.slice(-limit).reverse() };
}

/* ------------------------------------------------------------------ diffs -- */

/** A one-line unified diff with two lines of context, for the inline preview. */
function makeDiff(text, offset, before, after, rel) {
  const lines = scanLines(text);
  let idx = lines.findIndex((l) => offset >= l.start && offset < l.end);
  if (idx < 0) idx = 0;
  const from = Math.max(0, idx - 2);
  const to = Math.min(lines.length, idx + 3);
  const hunk = [];
  for (let i = from; i < to; i += 1) {
    if (i === idx) {
      hunk.push({ sign: '-', n: i + 1, text: lines[i].text });
      hunk.push({
        sign: '+',
        n: i + 1,
        text: lines[i].text.slice(0, offset - lines[i].start) + after + lines[i].text.slice(offset - lines[i].start + before.length),
      });
    } else {
      hunk.push({ sign: ' ', n: i + 1, text: lines[i].text });
    }
  }
  return {
    file: rel,
    line: idx + 1,
    before,
    after,
    hunk,
    bytesBefore: Buffer.byteLength(text, 'utf8'),
    bytesAfter: Buffer.byteLength(text, 'utf8') - Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8'),
  };
}

/* ----------------------------------------------------- the transformations -- */

/**
 * DOCTRINE — `**Status:** adopted-pending` → adopted / struck, inside ONE
 * entry. The pattern is searched only within that entry's span, so a file with
 * six pending entries can never have the wrong one flipped, and a second match
 * inside the same entry is a refusal rather than a first-wins guess.
 */
export function planDoctrine({ text, rel, entry, action, date }) {
  const entries = parseDoctrineFile(rel, text);
  const matches = entries.filter((e) => e.entry === entry);
  if (matches.length === 0) {
    return { ok: false, refused: 'entry-not-found', error: `no "## ${entry}" in ${rel}` };
  }
  if (matches.length > 1) {
    return { ok: false, refused: 'entry-ambiguous', error: `"## ${entry}" appears ${matches.length}× in ${rel}` };
  }
  const e = matches[0];
  const hits = e.pendingOffsets.length;
  if (hits !== 1) {
    return {
      ok: false,
      refused: hits === 0 ? 'pattern-absent' : 'pattern-ambiguous',
      error: `expected exactly 1 "${PENDING_STATUS}" status line in that entry, found ${hits}`,
      status: e.status,
    };
  }
  const offset = e.pendingOffsets[0];
  // The offset came from a parse; prove it still points at the literal before
  // splicing. A mismatch here means the parser and the file disagree — refuse.
  if (text.slice(offset, offset + PENDING_STATUS.length) !== PENDING_STATUS) {
    return { ok: false, refused: 'pattern-absent', error: 'the status line moved between parse and write' };
  }
  const after = statusLine(action, date);
  const next = text.slice(0, offset) + after + text.slice(offset + PENDING_STATUS.length);
  return {
    ok: true,
    next,
    diff: makeDiff(text, offset, PENDING_STATUS, after, rel),
    entry: e.entry,
    detail: after,
  };
}

/**
 * WIKI — `verified: false` → `verified: true`, INSIDE THE FRONTMATTER ONLY.
 * Only the five-byte token is replaced; the key, its spacing and every other
 * byte of the file are the originals. A body that discusses `verified: false` in
 * prose is out of the scoped region and cannot be hit.
 */
export function planWiki({ text, rel }) {
  const fm = readFrontmatter(text);
  if (!fm.present) return { ok: false, refused: 'no-frontmatter', error: `${rel} has no frontmatter block` };
  const span = text.slice(fm.start, fm.end);
  const re = /^([ \t]*verified:[ \t]*)false[ \t]*$/gm;
  const found = [...span.matchAll(re)];
  if (found.length !== 1) {
    return {
      ok: false,
      refused: found.length === 0 ? 'pattern-absent' : 'pattern-ambiguous',
      error: `expected exactly 1 "verified: false" line in the frontmatter, found ${found.length}`,
    };
  }
  const m = found[0];
  const offset = fm.start + m.index + m[1].length;
  const next = `${text.slice(0, offset)}true${text.slice(offset + 'false'.length)}`;
  return {
    ok: true,
    next,
    diff: makeDiff(text, offset, 'false', 'true', rel),
    detail: 'verified: true',
  };
}

/**
 * INBOX — move to `.trash/`. Never an overwrite: a name collision takes the next
 * free suffix, so dismissing two same-named drops keeps both. The destination is
 * computed here, checked to be inside `.trash`, and shown in the dry run.
 */
export function planTrash(rel) {
  const root = vaultRoot();
  const trash = join(root, TRASH_REL);
  const name = basename(rel);
  const stem = name.replace(/\.md$/i, '');
  let file = `${stem}.md`;
  let target = join(trash, file);
  for (let i = 2; existsSync(target) && i < 100; i += 1) {
    file = `${stem}-${i}.md`;
    target = join(trash, file);
  }
  if (existsSync(target)) {
    file = `${stem}-${Date.now()}.md`;
    target = join(trash, file);
  }
  if (resolve(target) !== resolve(trash, file)) {
    return { ok: false, refused: 'bad-target', error: 'refusing a destination outside .trash' };
  }
  return { ok: true, to: `${TRASH_REL}/${file}`, absTo: target, absTrash: trash };
}

/* ------------------------------------------------------------------ route -- */

/** GET /api/ledger/count — the two numbers the status bar shows. Same readers
    as `pending`, none of the payload: cheap enough for a one-minute poll. */
export function getLedgerCount(_req, res) {
  try {
    const doctrine = readDoctrine().entries.filter((e) => e.pending).length;
    const wiki = readWiki().items;
    const inbox = readInbox().items;
    const major = doctrine + wiki.filter((w) => w.major).length + inbox.filter((b) => b.major).length;
    res.json({ ok: true, major, total: doctrine + wiki.length + inbox.length, at: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}

/** GET /api/ledger/pending */
export function getPending(_req, res) {
  try {
    const doctrine = readDoctrine();
    const wiki = readWiki();
    const inbox = readInbox();

    /* Docket order: newest additions first. Doctrine files are append-only, so
     * in-file position is chronology; file mtime breaks ties across files. */
    const pending = doctrine.entries
      .filter((e) => e.pending)
      .sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.line - a.line))
      .map((e) => ({
      kind: 'doctrine',
      file: e.file,
      entry: e.entry,
      line: e.line,
      decision: e.decision,
      why: e.why,
      receipts: e.receipts,
      anchor: e.anchor,
      obsidian: e.obsidian,
      /* A pending doctrine entry is always major: it is a decision waiting
         to be made, and your keystroke is the only thing that can make it. */
      major: true,
    }));

    const counts = {
      doctrine: pending.length,
      wiki: wiki.items.length,
      inbox: inbox.items.length,
      total: pending.length + wiki.items.length + inbox.items.length,
      /* What actually needs a human. The page opens on these; the rest is
         behind a toggle. */
      major: pending.length + wiki.items.filter((w) => w.major).length + inbox.items.filter((b) => b.major).length,
    };

    res.json({
      ok: true,
      at: new Date().toISOString(),
      vault: basename(vaultRoot()),
      counts,
      doctrine: {
        items: pending,
        files: doctrine.files,
        totals: {
          entries: doctrine.entries.length,
          adopted: doctrine.entries.filter((e) => e.statusKind === 'adopted').length,
          struck: doctrine.entries.filter((e) => e.statusKind === 'struck').length,
          pending: pending.length,
        },
      },
      wiki: { items: wiki.items, total: wiki.total, verified: wiki.verified, excluded: wiki.excluded },
      inbox: { items: inbox.items },
      log: readLedgerLog(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}

const ACTIONS = {
  doctrine: new Set(['adopt', 'strike']),
  wiki: new Set(['verify']),
  inbox: new Set(['dismiss']),
};

/**
 * POST /api/ledger/act  { kind, file, entry?, action, dryRun? }
 *
 * The only mutation surface Psyche has on the vault. `defer` is not here on
 * purpose: deferring is a client-side decision to look at something later, and
 * it must not cost a write.
 */
export function postAct(req, res) {
  const payload = req.body ?? {};
  const kind = String(payload.kind ?? '').trim();
  const action = String(payload.action ?? '').trim();
  const dryRun = payload.dryRun === true || payload.dryRun === 'true';
  const entry = typeof payload.entry === 'string' ? payload.entry.trim() : '';

  const refuse = (code, error, extra = {}) =>
    res.status(400).json({ ok: false, refused: code, error, wrote: false, ...extra });

  if (!ACTIONS[kind]) return refuse('unknown-kind', `kind must be one of: ${Object.keys(ACTIONS).join(', ')}`);
  if (!ACTIONS[kind].has(action)) {
    return refuse('unknown-action', `${kind} accepts: ${[...ACTIONS[kind]].join(', ')}`);
  }

  const target = resolveTarget(payload.file);
  if (!target.ok) return refuse(target.refused, target.error);

  // The door a kind may use is fixed. A wiki verify cannot be aimed at Doctrine.
  const expectedRoot = { doctrine: 'Doctrine', wiki: 'Wiki', inbox: '+Inbox' }[kind];
  if (target.root !== expectedRoot) {
    return refuse('kind-path-mismatch', `${kind} acts on ${expectedRoot}/, not ${target.root}/`);
  }
  if (!existsSync(target.abs)) return refuse('not-found', `no such file: ${target.rel}`);

  const at = new Date();
  const date = today(at);

  /* -- inbox: a move, not an edit ---------------------------------------- */
  if (kind === 'inbox') {
    const plan = planTrash(target.rel);
    if (!plan.ok) return refuse(plan.refused, plan.error);
    const result = {
      ok: true,
      kind,
      action,
      dryRun,
      file: target.rel,
      to: plan.to,
      diff: { file: target.rel, kind: 'move', before: target.rel, after: plan.to, hunk: [] },
    };
    if (dryRun) return res.json({ ...result, wrote: false });

    const log = ensureLogWritable();
    if (!log.ok) {
      return res.status(500).json({ ok: false, refused: 'log-unwritable', wrote: false, error: log.error });
    }
    try {
      mkdirSync(plan.absTrash, { recursive: true });
      renameSync(target.abs, plan.absTo);
    } catch (err) {
      return res.status(500).json({ ok: false, wrote: false, error: String(err?.message || err) });
    }
    appendLog({ at: at.toISOString(), action: 'inbox.dismiss', file: target.rel, entry: '', detail: `→ ${plan.to}` });
    return res.json({ ...result, wrote: true, logged: true });
  }

  /* -- doctrine / wiki: one spliced string ------------------------------- */
  let text;
  try {
    text = readFileSync(target.abs, 'utf8');
  } catch (err) {
    return res.status(500).json({ ok: false, wrote: false, error: String(err?.message || err) });
  }

  const plan =
    kind === 'doctrine'
      ? planDoctrine({ text, rel: target.rel, entry, action, date })
      : planWiki({ text, rel: target.rel });

  if (!plan.ok) return refuse(plan.refused, plan.error, { file: target.rel, entry });

  const result = {
    ok: true,
    kind,
    action,
    dryRun,
    file: target.rel,
    entry: plan.entry ?? entry,
    diff: plan.diff,
  };
  if (dryRun) return res.json({ ...result, wrote: false });

  const log = ensureLogWritable();
  if (!log.ok) {
    return res.status(500).json({ ok: false, refused: 'log-unwritable', wrote: false, error: log.error });
  }
  try {
    writeFileSync(target.abs, plan.next, 'utf8');
  } catch (err) {
    return res.status(500).json({ ok: false, wrote: false, error: String(err?.message || err) });
  }
  appendLog({
    at: at.toISOString(),
    action: `${kind}.${action}`,
    file: target.rel,
    entry: plan.entry ?? entry,
    detail: plan.detail,
  });
  return res.json({ ...result, wrote: true, logged: true });
}

/* ------------------------------------------------------------ instruments -- */

/** `99-Meta/logs/<name>.log`, one `<date> <time> [key=n ...]` line per run, as the kit's scripts append it. */
function readRunLog(name) {
  const file = join(vaultRoot(), '99-Meta', 'logs', `${name}.log`);
  const source = `99-Meta/logs/${name}.log`;
  if (!existsSync(file)) return { present: false, source, runs: 0, last: null };
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { present: false, source, runs: 0, last: null };
  }
  const runs = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+ \S+)\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const fields = {};
    for (const kv of m[2].split(/\s+/)) {
      const p = kv.split('=');
      if (p.length === 2) fields[p[0]] = Number.parseInt(p[1], 10);
    }
    runs.push({ at: m[1], ...fields });
  }
  return { present: true, source, runs: runs.length, last: runs[runs.length - 1] ?? null, series: runs };
}

/** Wiki/log.md — `## [date] type | title`. Counts by type, nothing interpreted. */
export function countLogTypes(text) {
  const counts = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^##\s+\[\d{4}-\d{2}-\d{2}\]\s+([a-z][a-z-]*)\s*\|/i.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

function readWikiLog() {
  const file = join(vaultRoot(), 'Wiki', 'log.md');
  const source = 'Wiki/log.md';
  if (!existsSync(file)) return { present: false, source, types: {}, total: 0 };
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { present: false, source, types: {}, total: 0 };
  }
  const types = countLogTypes(text);
  return { present: true, source, types, total: Object.values(types).reduce((a, b) => a + b, 0) };
}

function countLiveSessions() {
  const dir = join(vaultRoot(), 'Wiki', 'sessions', 'live');
  if (!existsSync(dir)) return { present: false, source: 'Wiki/sessions/live/', count: 0 };
  try {
    return {
      present: true,
      source: 'Wiki/sessions/live/',
      count: readdirSync(dir).filter((n) => n.endsWith('.md')).length,
    };
  } catch {
    return { present: false, source: 'Wiki/sessions/live/', count: 0 };
  }
}

/**
 * GET /api/ledger/instruments — the counters strip.
 *
 * DISPLAY ONLY, and derived from artifacts that already exist. No counter here
 * introduces tracking: every one carries the `source` it was read from, and an
 * artifact this machine does not have reports `present: false` rather than a
 * zero, because a zero and an absence are different readings.
 */
export function getInstruments(_req, res) {
  try {
    const doctrine = readDoctrine();
    const wiki = readWiki();
    const inbox = readInbox();
    const harvest = readRunLog('harvest');
    const autocommit = readRunLog('autocommit');
    const wikiLog = readWikiLog();
    const sessions = countLiveSessions();
    const log = readLedgerLog(1);

    const adopted = doctrine.entries.filter((e) => e.statusKind === 'adopted').length;
    const struck = doctrine.entries.filter((e) => e.statusKind === 'struck').length;
    const pending = doctrine.entries.filter((e) => e.pending).length;
    const decided = adopted + struck;

    const counters = [
      {
        id: 'doctrine-decided',
        k: 'doctrine decided',
        v: decided,
        of: doctrine.entries.length,
        source: 'Doctrine/*.md · **Status:** lines',
      },
      { id: 'doctrine-pending', k: 'awaiting you', v: pending, source: 'Doctrine/*.md · adopted-pending' },
      {
        id: 'wiki-verified',
        k: 'wiki verified',
        v: wiki.verified,
        of: wiki.total,
        source: 'Wiki/**/*.md · frontmatter verified:',
      },
      { id: 'wiki-unverified', k: 'unverified', v: wiki.items.length, source: 'Wiki/**/*.md, session records excluded' },
      { id: 'inbox', k: 'inbox', v: inbox.items.length, source: '+Inbox/*.md' },
      {
        id: 'ingests',
        k: 'ingests logged',
        v: wikiLog.types.ingest ?? 0,
        source: wikiLog.source,
        present: wikiLog.present,
      },
      { id: 'sessions', k: 'live sessions', v: sessions.count, source: sessions.source, present: sessions.present },
      {
        id: 'harvest',
        k: 'last harvest',
        v: harvest.last ? harvest.last.scanned ?? 0 : null,
        unit: 'scanned',
        source: harvest.source,
        present: harvest.present,
        note: harvest.last ? `${harvest.last.at} · new ${harvest.last.new ?? 0}` : null,
      },
      {
        id: 'autocommit',
        k: 'autocommit',
        v: autocommit.present ? autocommit.runs : null,
        source: autocommit.source,
        present: autocommit.present,
        note: autocommit.present ? autocommit.last?.at ?? null : 'no such artifact on this machine',
      },
      {
        id: 'ledger-actions',
        k: 'ledger actions',
        v: log.count,
        source: LOG_REL,
        present: log.present,
        note: log.present ? null : 'no action taken yet',
      },
    ];

    res.json({
      ok: true,
      at: new Date().toISOString(),
      counters,
      logTypes: wikiLog.types,
      harvest,
      doctrine: { adopted, struck, pending, entries: doctrine.entries.length },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
