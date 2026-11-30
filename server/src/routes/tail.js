/**
 * GET /api/tail/:sessionId — Server-Sent Events over a session's JSONL transcript.
 *
 * Works across all three harnesses (`claude`, `agy`, `grok`). The transcript on
 * disk is the interface; nothing has to have been launched from here.
 *
 * PARSE DEFENSIVELY. A transcript is a single-line-JSON append log written by a
 * process that is still running: the last line is routinely a half-written
 * object, records gain fields between CLI versions, and content blocks come in
 * shapes this file has never seen. Every unknown is skipped, never thrown on —
 * one malformed line must not end a stream that is otherwise perfectly good.
 *
 * Wire format:
 *   event: entry      one rendered row (role, kind, text, tool summary)
 *   event: ready      backfill finished; everything after this is live
 *   event: meta       file rotated / truncated / vanished
 *   : ping            heartbeat comment every 15s so proxies keep the socket
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import chokidar from 'chokidar';
import {
  findTranscriptWithHarness,
  readTailText,
  isSessionId,
  renderRecordForHarness,
} from '../transcripts.js';

const HEARTBEAT_MS = 15_000;
/** chokidar is primary; this is the backstop for the appends fs.watch misses. */
const POLL_MS = 2_500;
const DEFAULT_HISTORY = 60;
const MAX_HISTORY = 400;

/* --------------------------------------------------------------- rendering -- */

/**
 * One transcript record -> zero or more feed rows. Supports `claude` by default
 * and delegates to `agy` or `grok` when `harness` is specified or auto-detected
 * from the record shape.
 */
export function renderRecord(record, harness = 'claude') {
  if (!record || typeof record !== 'object') return [];
  // Auto-detect Antigravity or Grok record shapes if caller didn't pass harness
  if (
    harness === 'claude' &&
    typeof record.step_index === 'number' &&
    (record.type === 'USER_INPUT' || record.type === 'PLANNER_RESPONSE' || record.type === 'GENERIC')
  ) {
    return renderRecordForHarness(record, 'agy');
  }
  if (harness === 'claude' && record.params?.update?.sessionUpdate) {
    return renderRecordForHarness(record, 'grok');
  }
  return renderRecordForHarness(record, harness);
}

/** Split a chunk into complete lines, returning the trailing partial separately. */
function splitLines(carry, chunk) {
  const text = carry + chunk;
  const lines = text.split('\n');
  const partial = lines.pop() ?? '';
  return { lines, partial };
}

export function parseLines(lines, harness = 'claude') {
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let record;
    try {
      record = JSON.parse(trimmed);
    } catch {
      continue; // half-written tail line, or a line straddling our read window
    }
    for (const row of renderRecord(record, harness)) rows.push(row);
  }
  return rows;
}
/* --------------------------------------------------------------- streams -- */

/**
 * One transcript file, followed.
 *
 * `backfill` RETURNS its rows instead of emitting them, which is the whole
 * reason this is a separate piece: a conversation has to merge two files'
 * history into one timeline before a single row is sent. The single-session
 * route just emits what it gets back, so both paths keep one implementation of
 * the delicate part — rotation, the straddling partial line, the carry.
 */
function createFollower({ path, harness, decorate, onRows, onMeta }) {
  let offset = 0;
  let carry = '';
  let reading = false;
  let closed = false;

  const rowsFrom = (lines) => parseLines(lines, harness).map(decorate);

  async function backfill() {
    const { text, size } = await readTailText(path);
    offset = size;
    return rowsFrom(text.split('\n'));
  }

  async function drain() {
    if (closed || reading) return;
    reading = true;
    try {
      let size;
      try {
        ({ size } = await stat(path));
      } catch {
        onMeta({ kind: 'gone', message: 'transcript no longer on disk' });
        return;
      }
      if (size < offset) {
        // Rotated or rewritten under us — start over rather than emit garbage.
        onMeta({ kind: 'truncated', from: offset, to: size });
        offset = 0;
        carry = '';
      }
      if (size === offset) return;

      const from = offset;
      offset = size;
      const chunks = [];
      await new Promise((resolve, reject) => {
        const stream = createReadStream(path, { start: from, end: size - 1, encoding: 'utf8' });
        stream.on('data', (c) => chunks.push(c));
        stream.on('end', resolve);
        stream.on('error', reject);
      });

      const { lines, partial } = splitLines(carry, chunks.join(''));
      carry = partial;
      const rows = rowsFrom(lines);
      if (rows.length) onRows(rows);
    } catch (err) {
      onMeta({ kind: 'error', message: String(err?.message || err) });
    } finally {
      reading = false;
    }
  }

  const watcher = chokidar.watch(path, {
    ignoreInitial: true,
    awaitWriteFinish: false,
    persistent: true,
  });
  watcher.on('change', () => void drain());
  watcher.on('unlink', () => onMeta({ kind: 'gone', message: 'transcript deleted' }));
  watcher.on('error', (err) => onMeta({ kind: 'error', message: String(err?.message || err) }));

  // fs.watch on Windows can coalesce or drop notifications on a file being
  // appended to many times a second. A cheap stat poll guarantees liveness.
  const poll = setInterval(() => void drain(), POLL_MS);

  return {
    backfill,
    get offset() {
      return offset;
    },
    close() {
      closed = true;
      clearInterval(poll);
      void watcher.close();
    },
  };
}

/** The SSE envelope both routes share: headers, sequence, heartbeat, teardown. */
function openStream(req, res) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  let seq = 0;
  let closed = false;
  const onTeardown = [];

  const emit = (event, payload) => {
    if (closed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const entry = (row, live) => emit('entry', { ...row, seq: (seq += 1), live });

  const heartbeat = setInterval(() => {
    if (!closed) res.write(`: ping ${Date.now()}\n\n`);
  }, HEARTBEAT_MS);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const fn of onTeardown) {
      try {
        fn();
      } catch {
        /* a follower that is already shut is not an error */
      }
    }
    try {
      res.end();
    } catch {
      /* already gone */
    }
  };

  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('error', cleanup);

  return {
    emit,
    entry,
    onTeardown: (fn) => onTeardown.push(fn),
    get count() {
      return seq;
    },
  };
}

/* ------------------------------------------------------------------- route -- */

export async function tailSession(req, res) {
  const sessionId = String(req.params.id ?? '');
  if (!isSessionId(sessionId)) {
    res.status(400).json({ ok: false, error: 'session id must be a UUID' });
    return;
  }

  const hit = await findTranscriptWithHarness(sessionId);
  if (!hit) {
    res.status(404).json({ ok: false, error: 'no transcript on disk for that session', sessionId });
    return;
  }
  const { path, harness } = hit;
  const history = readHistory(req);

  const stream = openStream(req, res);
  const follower = createFollower({
    path,
    harness,
    decorate: (row) => row,
    onRows: (rows) => {
      for (const row of rows) stream.entry(row, true);
    },
    onMeta: (meta) => stream.emit('meta', meta),
  });
  stream.onTeardown(() => follower.close());

  try {
    const rows = await follower.backfill();
    for (const row of rows.slice(-history)) stream.entry(row, false);
  } catch (err) {
    stream.emit('meta', { kind: 'error', message: String(err?.message || err) });
  }

  stream.emit('ready', {
    sessionId,
    harness,
    path: path.replace(/\\/g, '/'),
    offset: follower.offset,
    backfilled: stream.count,
    history,
    at: new Date().toISOString(),
  });
}

/* ------------------------------------------------- the conversation route -- */

/**
 * A row carries a timestamp only when its record did. One that does not is a
 * continuation of the row above it IN ITS OWN FILE, so it inherits that file's
 * last seen stamp — without this every untimed row sorts to the front and the
 * two voices interleave in an order neither of them spoke in.
 */
export function stampForward(rows) {
  let last = null;
  return rows.map((row) => {
    if (typeof row.ts === 'string' && row.ts) last = row.ts;
    return row.ts ? row : { ...row, ts: last };
  });
}

/**
 * Two sides' backfills into one timeline. `sort` is stable (ES2019), so rows
 * sharing a stamp — or sharing the null that means "before anything was
 * timed" — keep the order they were read in rather than shuffling per call.
 */
export function mergeTurns(left, right) {
  return [...stampForward(left), ...stampForward(right)].sort((a, b) =>
    String(a.ts ?? '').localeCompare(String(b.ts ?? '')),
  );
}

function readHistory(req) {
  return Math.min(
    MAX_HISTORY,
    Math.max(0, Number.parseInt(String(req.query.history ?? DEFAULT_HISTORY), 10) || DEFAULT_HISTORY),
  );
}

/**
 * GET /api/converse?a=<sessionId>&b=<sessionId> — two transcripts, one stream.
 *
 * WHY THE SERVER MERGES. Two EventSources would be the obvious client-side
 * answer and it is the wrong one twice over: Fleet's STREAM_LIMIT is 4 against
 * a 6-connection HTTP/1.1 ceiling, so a second socket per conversation starves
 * the wall; and the ordering would then depend on which socket was scheduled
 * first, which is not an ordering at all. One stream, merged here, against the
 * timestamps the records actually carry.
 *
 * LIVE ONLY, BY DESIGN. This is an instrument reading — is it running, what is
 * it saying now, do I step in — and the backfill is just enough context to
 * make the live rows legible. It is not a searchable archive: reading what was
 * said yesterday is the vault's job, through the bridge's session notes.
 */
export async function tailConversation(req, res) {
  const ids = [String(req.query.a ?? ''), String(req.query.b ?? '')];
  if (!ids.every((id) => isSessionId(id))) {
    res.status(400).json({ ok: false, error: 'both a and b must be session UUIDs' });
    return;
  }
  if (ids[0] === ids[1]) {
    res.status(400).json({ ok: false, error: 'a conversation needs two different sessions' });
    return;
  }

  const hits = await Promise.all(ids.map((id) => findTranscriptWithHarness(id)));
  const missing = ids.filter((_, i) => !hits[i]);
  if (missing.length) {
    res.status(404).json({
      ok: false,
      error: 'no transcript on disk for that session',
      missing,
    });
    return;
  }

  const history = readHistory(req);
  const stream = openStream(req, res);

  const sides = ids.map((sessionId, i) => {
    const { path, harness } = hits[i];
    const side = i === 0 ? 'a' : 'b';
    const follower = createFollower({
      path,
      harness,
      decorate: (row) => ({ ...row, side, sessionId, harness }),
      onRows: (rows) => {
        for (const row of rows) stream.entry(row, true);
      },
      onMeta: (meta) => stream.emit('meta', { ...meta, side, sessionId }),
    });
    stream.onTeardown(() => follower.close());
    return { sessionId, side, harness, path, follower };
  });

  try {
    const [left, right] = await Promise.all(sides.map((s) => s.follower.backfill()));
    for (const row of mergeTurns(left, right).slice(-history)) stream.entry(row, false);
  } catch (err) {
    stream.emit('meta', { kind: 'error', message: String(err?.message || err) });
  }

  stream.emit('ready', {
    conversation: ids.join('+'),
    sides: sides.map(({ sessionId, side, harness, path, follower }) => ({
      sessionId,
      side,
      harness,
      path: path.replace(/\\/g, '/'),
      offset: follower.offset,
    })),
    backfilled: stream.count,
    history,
    at: new Date().toISOString(),
  });
}
