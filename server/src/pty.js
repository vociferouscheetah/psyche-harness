/**
 * pty.js — the terminal registry. THE SERVER OWNS THE PTYS.
 *
 * This is the one architectural decision the whole page rests on: a pty belongs
 * to this process, not to the browser tab that spawned it. Close the tab, reload
 * the app, lose the wifi — the agent session underneath keeps running, and
 * the next socket that asks for that pane gets it back *with its scrollback*.
 *
 * Three rules make that true:
 *
 *  1. A socket closing calls `detach`, never `kill`. Killing is an explicit act
 *     the human performs; the transport is not allowed to perform it by accident.
 *  2. Every pane keeps a ring buffer of its own output. Reattaching replays it,
 *     so a reconnect looks like a redraw rather than a fresh, empty shell.
 *  3. Four live panes, hard cap. The dashboard makes parallelism
 *     visible, not encouraged — a fifth pane is refused with a reason, not
 *     silently queued.
 *
 * Exited panes stay in the registry with their scrollback so you can read why
 * something died; they stop counting against the cap immediately and are reaped
 * after REAP_AFTER_MS.
 */

import { createRequire } from 'node:module';
import { config, projectByName } from './config.js';
import { agentExe, spawnSpec, cwdExists, sessionEnv } from './exec.js';

const require = createRequire(import.meta.url);

/** node-pty is native. If its binding is missing we say so instead of crashing. */
let ptyLib = null;
let ptyLoadError = null;
try {
  ptyLib = require('node-pty');
} catch (err) {
  ptyLoadError = String(err?.message || err);
}

/** The live-pane cap. Four panes is a cockpit; twelve is a wall of noise. */
export const MAX_PANES = 4;

/** Scrollback kept per pane, in characters. ~2000 lines of dense output. */
const RING_LIMIT = 256 * 1024;

/** How long a dead pane's scrollback stays readable before it is dropped. */
const REAP_AFTER_MS = 10 * 60 * 1000;

const PANE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** paneId -> pane record. The registry. */
const panes = new Map();

/** Every open /api/pty socket, so registry changes can be broadcast. */
const sockets = new Set();

/** probeUrl -> { ok: boolean, why: string | null } cached from background HTTP checks. */
const probeCache = new Map();

export async function refreshProfileProbes() {
  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  await Promise.all(
    profiles
      .filter((p) => p && typeof p.probe === 'string' && p.probe)
      .map(async (p) => {
        try {
          const res = await fetch(p.probe, { signal: AbortSignal.timeout(1200) });
          probeCache.set(p.probe, {
            ok: res.ok,
            why: res.ok ? null : `probe returned HTTP ${res.status}`,
          });
        } catch {
          probeCache.set(p.probe, { ok: false, why: `probe unreachable (${p.probe})` });
        }
      }),
  );
}

// Kick off an initial non-blocking probe pass on boot.
refreshProfileProbes().catch(() => {});

/* ------------------------------------------------------------ ring buffer -- */

function makeRing() {
  return { chunks: [], length: 0 };
}

function ringPush(ring, text) {
  ring.chunks.push(text);
  ring.length += text.length;
  while (ring.length > RING_LIMIT && ring.chunks.length > 1) {
    ring.length -= ring.chunks.shift().length;
  }
  // A single chunk larger than the whole ring: keep only its tail.
  if (ring.length > RING_LIMIT && ring.chunks.length === 1) {
    ring.chunks[0] = ring.chunks[0].slice(-RING_LIMIT);
    ring.length = ring.chunks[0].length;
  }
}

const ringText = (ring) => ring.chunks.join('');

/* -------------------------------------------------------- output batching -- */

const OUT_WINDOW_MS = 8;
/** Never let a window hold more than this — flush early and keep the pipe moving. */
const OUT_MAX_BYTES = 128 * 1024;

function flushOut(pane) {
  if (!pane.outBuf.length) return;
  const d = pane.outBuf.length === 1 ? pane.outBuf[0] : pane.outBuf.join('');
  pane.outBuf = [];
  pane.outLen = 0;
  for (const ws of pane.clients) send(ws, { t: 'd', pane: pane.id, d });
}

function queueOut(pane, data) {
  pane.outBuf.push(data);
  pane.outLen += data.length;
  if (pane.outTimer) {
    if (pane.outLen >= OUT_MAX_BYTES) flushOut(pane);
    return;
  }
  flushOut(pane);
  pane.outTimer = setTimeout(() => {
    pane.outTimer = null;
    flushOut(pane);
  }, OUT_WINDOW_MS);
  pane.outTimer.unref?.();
}

/** Stop the window and push whatever it is holding. Called before anything that
    must not race the buffer: an exit notice, a detach, a dispose. */
function drainOut(pane) {
  if (pane.outTimer) {
    clearTimeout(pane.outTimer);
    pane.outTimer = null;
  }
  flushOut(pane);
}

/* ---------------------------------------------------------------- helpers -- */

export function listProfiles() {
  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  return profiles.map((p) => {
    let available = true;
    let why = null;
    if (p.harness !== 'shell') {
      const bin = agentExe(p.harness);
      if (!bin) {
        available = false;
        why = `${p.harness} not on PATH`;
      } else if (p.probe) {
        const probeState = probeCache.get(p.probe);
        if (!probeState || !probeState.ok) {
          available = false;
          why = probeState?.why ?? `probe unreachable (${p.probe})`;
        }
      }
    }
    return {
      name: p.name,
      label: p.label || p.name,
      harness: p.harness,
      model: p.model ?? null,
      effort: p.effort ?? null,
      tier: p.tier ?? null,
      available,
      why,
    };
  });
}

export function ptyStatus() {
  return {
    ok: Boolean(ptyLib),
    error: ptyLoadError,
    cap: MAX_PANES,
    live: liveCount(),
    total: panes.size,
    profiles: listProfiles(),
  };
}

export function liveCount() {
  let n = 0;
  for (const pane of panes.values()) if (!pane.exited) n += 1;
  return n;
}

/** The serialisable view of a pane — what the app renders, never the pty handle. */
export function paneSummary(pane) {
  return {
    id: pane.id,
    name: pane.name,
    project: pane.project,
    cwd: pane.cwd,
    kind: pane.kind,
    harness: pane.harness ?? null,
    tier: pane.tier ?? null,
    command: pane.command,
    pid: pane.pid,
    cols: pane.cols,
    rows: pane.rows,
    createdAt: pane.createdAt,
    lastActivity: new Date(pane.lastActivityMs).toISOString(),
    bytes: pane.bytes,
    scrollback: pane.ring.length,
    clients: pane.clients.size,
    exited: pane.exited,
    exitCode: pane.exitCode,
    signal: pane.signal,
  };
}

export function listPanes() {
  return [...panes.values()].map(paneSummary).sort((a, b) => a.id.localeCompare(b.id));
}

/* ---------------------------------------------------------------- spawning -- */

function profileByName(kind) {
  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  return (
    profiles.find((p) => p.name === kind) ??
    (kind === 'claude' ? profiles.find((p) => p.name === 'opus' || p.harness === 'claude') ?? null : null)
  );
}

/**
 * Resolve a profile name (`opus`, `fable`, `argon`, `grok`, `sonnet`, `flash`, `qwen`, `hermes`, `shell`)
 * into its executable, argv, display label, and profile metadata.
 */
export function commandFor(kind = 'opus') {
  const profile = profileByName(kind);
  if (!profile) {
    const err = new Error(`unknown profile "${kind}" — it must be listed in psyche.config.json`);
    err.code = 'BAD_PROFILE';
    throw err;
  }

  if (profile.harness === 'shell') {
    const shell = process.env.ComSpec || 'cmd.exe';
    return { exe: shell, args: [], label: shell.split(/[\\/]/).pop(), profile };
  }

  const exe = agentExe(profile.harness);
  if (!exe) {
    const err = new Error(`${profile.harness} CLI not found on PATH — cannot spawn "${profile.name}" pane`);
    err.code = profile.harness === 'claude' ? 'NO_CLAUDE' : 'NO_AGENT';
    throw err;
  }

  const args = [];
  if (profile.model) {
    args.push('--model', profile.model);
  }
  if (profile.effort) {
    // `agy` rejects `--effort` when the model name already carries an effort suffix
    // like `gemini-4-argon-high`, so never pass both.
    const agySuffixConflict =
      profile.harness === 'agy' && /-(low|medium|high|max|xhigh)$/i.test(String(profile.model || ''));
    if (!agySuffixConflict) {
      args.push('--effort', profile.effort);
    }
  }

  return { exe, args, label: profile.name, profile };
}

/**
 * Spawn a pane. Throws with a `.code` a caller can turn into a clean message:
 * PTY_UNAVAILABLE, BAD_PANE_ID, PANE_EXISTS, CAP_REACHED, BAD_PROJECT, BAD_PROFILE, NO_CLAUDE, NO_AGENT.
 */
export function spawnPane({ id, project, kind = 'opus', cols = 100, rows = 30, name }) {
  if (!ptyLib) {
    const err = new Error(`node-pty unavailable: ${ptyLoadError}`);
    err.code = 'PTY_UNAVAILABLE';
    throw err;
  }
  if (!PANE_ID_RE.test(String(id ?? ''))) {
    const err = new Error('pane id must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}');
    err.code = 'BAD_PANE_ID';
    throw err;
  }

  const existing = panes.get(id);
  if (existing && !existing.exited) {
    const err = new Error(`pane "${id}" is already live — attach to it instead of respawning`);
    err.code = 'PANE_EXISTS';
    throw err;
  }
  if (liveCount() >= MAX_PANES) {
    const err = new Error(`pane cap reached (${MAX_PANES} live) — kill one before spawning another`);
    err.code = 'CAP_REACHED';
    throw err;
  }

  const entry = projectByName(project);
  if (!entry) {
    const err = new Error(`unknown project "${project}" — it must be listed in psyche.config.json`);
    err.code = 'BAD_PROJECT';
    throw err;
  }
  if (!cwdExists(entry.path)) {
    const err = new Error(`project "${project}" points at a missing directory: ${entry.path}`);
    err.code = 'BAD_PROJECT';
    throw err;
  }

  const { exe, args, label, profile } = commandFor(kind || 'opus');
  const spec = spawnSpec(exe, args);

  // A dead pane with this id is being replaced; drop it before taking the slot.
  if (existing) panes.delete(id);

  const envExtra = { TERM: 'xterm-256color', PSYCHE_PANE: id };
  if (profile.tier) envExtra.PSYCHE_TIER = profile.tier;

  const term = ptyLib.spawn(spec.file, spec.args, {
    name: 'xterm-256color',
    cols: clampDim(cols, 20, 400, 100),
    rows: clampDim(rows, 5, 200, 30),
    cwd: entry.path,
    // sessionEnv, not process.env: a daemon started from inside a Claude Code
    // session would otherwise hand every pane CLAUDE_CODE_CHILD_SESSION and the
    // claude in it would quietly stop saving its transcript (exec.js).
    // PSYCHE_TIER, from the resolved profile, lets a PreToolUse hook enforce
    // write scopes and shell permissions.
    env: sessionEnv(envExtra),
    useConpty: true,
  });

  const pane = {
    id,
    name: name || `${label} · ${entry.name}`,
    project: entry.name,
    cwd: entry.path,
    kind: profile.name,
    harness: profile.harness,
    tier: profile.tier ?? null,
    command: label,
    term,
    pid: term.pid,
    cols: clampDim(cols, 20, 400, 100),
    rows: clampDim(rows, 5, 200, 30),
    ring: makeRing(),
    bytes: 0,
    clients: new Set(),
    /* The coalescing window (see queueOut). */
    outBuf: [],
    outLen: 0,
    outTimer: null,
    createdAt: new Date().toISOString(),
    /* Epoch ms, formatted only when a summary is asked for: pty chunks arrive
       hundreds a second. */
    lastActivityMs: Date.now(),
    exited: false,
    exitCode: null,
    signal: null,
    reapTimer: null,
  };

  term.onData((data) => {
    pane.bytes += data.length;
    pane.lastActivityMs = Date.now();
    ringPush(pane.ring, data);
    queueOut(pane, data);
  });

  term.onExit(({ exitCode, signal }) => {
    pane.exited = true;
    pane.exitCode = exitCode ?? null;
    pane.signal = signal ?? null;
    pane.lastActivityMs = Date.now();
    // The last of the process's output has to land before its epitaph does.
    drainOut(pane);
    const notice = `\r\n\x1b[90m── pane exited (code ${exitCode ?? '?'}) ──\x1b[0m\r\n`;
    ringPush(pane.ring, notice);
    for (const ws of pane.clients) {
      send(ws, { t: 'd', pane: pane.id, d: notice });
      send(ws, { t: 'exit', pane: pane.id, code: pane.exitCode, signal: pane.signal });
    }
    pane.reapTimer = setTimeout(() => panes.delete(pane.id), REAP_AFTER_MS);
    pane.reapTimer.unref?.();
    broadcastPanes();
  });

  panes.set(id, pane);
  broadcastPanes();
  return pane;
}

function clampDim(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/* -------------------------------------------------------------- lifecycle -- */

export function killPane(id) {
  const pane = panes.get(id);
  if (!pane) return { ok: false, error: `no pane "${id}"` };
  if (pane.exited) return { ok: true, alreadyExited: true };
  try {
    pane.term.kill();
  } catch (err) {
    // ConPTY occasionally throws if the child is already gone; that is success.
    if (!pane.exited) return { ok: false, error: String(err?.message || err) };
  }
  return { ok: true };
}

/** Forget a pane entirely — its scrollback goes with it. */
export function disposePane(id) {
  const pane = panes.get(id);
  if (!pane) return { ok: false, error: `no pane "${id}"` };
  if (!pane.exited) killPane(id);
  if (pane.reapTimer) clearTimeout(pane.reapTimer);
  drainOut(pane);
  panes.delete(id);
  broadcastPanes();
  return { ok: true };
}

export function writePane(id, data) {
  const pane = panes.get(id);
  if (!pane || pane.exited) return false;
  try {
    pane.term.write(data);
    return true;
  } catch {
    return false;
  }
}

export function resizePane(id, cols, rows) {
  const pane = panes.get(id);
  if (!pane || pane.exited) return false;
  const c = clampDim(cols, 20, 400, pane.cols);
  const r = clampDim(rows, 5, 200, pane.rows);
  if (c === pane.cols && r === pane.rows) return true;
  try {
    pane.term.resize(c, r);
    pane.cols = c;
    pane.rows = r;
    return true;
  } catch {
    return false;
  }
}

/** Shut every pane down — used by tests and by a clean server exit. */
export function killAll() {
  for (const id of [...panes.keys()]) disposePane(id);
}

/* ----------------------------------------------------------------- socket -- */

function send(ws, payload) {
  if (ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    /* a socket that cannot be written to will close on its own */
  }
}

function broadcastPanes() {
  const list = listPanes();
  for (const ws of sockets) send(ws, { t: 'panes', panes: list, cap: MAX_PANES, live: liveCount() });
}

function attach(ws, pane, { replay = true } = {}) {
  // One socket drives one pane. Attaching elsewhere detaches cleanly first.
  if (ws.psychePane && ws.psychePane !== pane.id) {
    panes.get(ws.psychePane)?.clients.delete(ws);
  }
  /* BEFORE the new client joins, and before the replay. The coalescing window
     may be holding output that is ALREADY in the ring — replaying the ring and
     then flushing the window at a client that had just joined would show it the
     tail twice. Drained here, the ring is the whole truth again. */
  drainOut(pane);
  ws.psychePane = pane.id;
  pane.clients.add(ws);
  send(ws, { t: 'attached', pane: paneSummary(pane), replay });
  if (replay && pane.ring.length) send(ws, { t: 'd', pane: pane.id, d: ringText(pane.ring) });
  if (pane.exited) send(ws, { t: 'exit', pane: pane.id, code: pane.exitCode, signal: pane.signal });
  broadcastPanes();
}

/**
 * The /api/pty websocket. Frames are JSON both ways — the volume here is a
 * human typing and a terminal repainting, not a video stream, and being able
 * to read the wire in devtools is worth more than the framing bytes saved.
 */
export function handlePtyConnection(ws) {
  sockets.add(ws);
  ws.psychePane = null;

  send(ws, {
    t: 'hello',
    ...ptyStatus(),
    panes: listPanes(),
    projects: config.projects.map((p) => ({ name: p.name, path: p.path })),
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      send(ws, { t: 'err', m: 'malformed frame — JSON only' });
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.t) {
      case 'attach': {
        const id = String(msg.pane ?? '');
        const existing = panes.get(id);
        if (existing) {
          if (msg.cols && msg.rows && !existing.exited) resizePane(id, msg.cols, msg.rows);
          attach(ws, existing, { replay: msg.replay !== false });
          return;
        }
        if (!msg.spawn) {
          send(ws, { t: 'err', m: `no pane "${id}"`, code: 'NO_PANE', pane: id });
          return;
        }
        try {
          const pane = spawnPane({
            id,
            project: msg.project,
            kind: msg.kind,
            cols: msg.cols,
            rows: msg.rows,
            name: msg.name,
          });
          attach(ws, pane, { replay: false });
        } catch (err) {
          send(ws, { t: 'err', m: String(err?.message || err), code: err?.code ?? 'SPAWN_FAILED', pane: id });
        }
        return;
      }

      case 'input':
        if (ws.psychePane && typeof msg.d === 'string') writePane(ws.psychePane, msg.d);
        return;

      case 'resize':
        if (ws.psychePane) resizePane(ws.psychePane, msg.cols, msg.rows);
        return;

      case 'kill': {
        const id = msg.pane ?? ws.psychePane;
        const result = id ? killPane(String(id)) : { ok: false, error: 'no pane selected' };
        if (!result.ok) send(ws, { t: 'err', m: result.error, code: 'KILL_FAILED', pane: id });
        return;
      }

      case 'dispose': {
        const id = msg.pane ?? ws.psychePane;
        if (id) disposePane(String(id));
        if (ws.psychePane === id) ws.psychePane = null;
        return;
      }

      case 'detach': {
        if (ws.psychePane) panes.get(ws.psychePane)?.clients.delete(ws);
        ws.psychePane = null;
        broadcastPanes();
        return;
      }

      case 'list':
        send(ws, { t: 'panes', panes: listPanes(), cap: MAX_PANES, live: liveCount() });
        return;

      case 'ping':
        send(ws, { t: 'pong', at: Date.now() });
        return;

      default:
        send(ws, { t: 'err', m: `unknown frame "${msg.t}"` });
    }
  });

  // THE RULE: a closing socket detaches. It never kills. The pty outlives the tab.
  ws.on('close', () => {
    sockets.delete(ws);
    if (ws.psychePane) panes.get(ws.psychePane)?.clients.delete(ws);
    ws.psychePane = null;
  });

  ws.on('error', () => {
    sockets.delete(ws);
    if (ws.psychePane) panes.get(ws.psychePane)?.clients.delete(ws);
  });
}

/** GET /api/pty/panes — the same registry view, for a page that has not opened a socket yet. */
export function getPanes(_req, res) {
  res.json({ ok: true, ...ptyStatus(), panes: listPanes() });
}
