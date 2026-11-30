import { createServer } from 'node:http';
import { appendFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { config, PORT, repoRoot } from './config.js';
import { getSessions } from './routes/sessions.js';
import { tailConversation, tailSession } from './routes/tail.js';
import { postDispatch, postResume, getResumeEligibility } from './routes/dispatch.js';
import { getGraphCount, getAgents } from './routes/probe.js';
import { getTokens } from './routes/tokens.js';
import { getQueue } from './routes/queue.js';
import { getAnamnesis } from './routes/anamnesis.js';
import { getPending, postAct, getInstruments, getLedgerCount } from './routes/ledger.js';
import { handlePtyConnection, getPanes, ptyStatus, killAll } from './pty.js';

/* ---------------------------------------------------- this machine only ---- */

/**
 * The daemon answers this machine and nothing else: /api/pty hands whoever
 * connects a live shell. listen() binds every interface (both stacks, so
 * `localhost` resolves either way), so three checks do the refusing:
 *
 *   1. PEER    a connection from another machine is dropped on accept;
 *   2. HOST    a request must name a loopback host (defeats DNS rebinding);
 *   3. ORIGIN  a browser request must come from a loopback page (WebSockets
 *              ignore CORS). Non-browser clients send no Origin, and pass.
 *
 * ponytail: a cross-site <img>/<iframe> GET carries no Origin, so it still reaches
 * the GET routes — all read-only and unreadable cross-origin. Add a
 * `Sec-Fetch-Site: cross-site` refusal if a GET route ever gains a side effect.
 */
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLoopbackPeer = (address = '') => address === '::1' || /^(::ffff:)?127\./.test(address);
const loopbackUrl = (url) => {
  try {
    return LOOPBACK_NAMES.has(new URL(url).hostname);
  } catch {
    return false; // includes the literal Origin `null` a sandboxed frame sends
  }
};
const fromThisMachine = ({ headers: { host, origin } }) =>
  (host === undefined || loopbackUrl(`http://${host}`)) &&
  (origin === undefined || loopbackUrl(origin));

const app = express();
app.use((req, res, next) => (fromThisMachine(req) ? next() : res.status(403).end()));
app.use(express.json({ limit: '1mb' }));

const startedAt = new Date().toISOString();
const appDist = resolve(repoRoot, 'app', 'dist');

/* ---------------------------------------------------- the flight recorder ---- */

/**
 * The daemon runs hidden and owns every pane, so it must outlive its own bugs:
 * every unhandled rejection or exception is appended to `psyche-crash.log` (the
 * only account there is of a death) and the process stays up. One route
 * forgetting a `.catch()` is a bug in one request, not a reason to end every
 * open session.
 */
const CRASH_LOG = resolve(repoRoot, 'server', 'psyche-crash.log');
function record(kind, err) {
  const stack = err instanceof Error ? (err.stack ?? err.message) : String(err);
  const entry = `\n[${new Date().toISOString()}] ${kind}\n${stack}\n`;
  try {
    appendFileSync(CRASH_LOG, entry);
  } catch {
    /* If the log itself cannot be written, stderr is all that is left. */
  }
  console.error(entry);
}
process.on('unhandledRejection', (reason) => record('unhandledRejection', reason));
process.on('uncaughtException', (err) => record('uncaughtException', err));

/* ---------------------------------------------------------------- api ---- */

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    name: 'psyche',
    version: '0.1.0',
    startedAt,
    port: PORT,
    node: process.version,
    mode: existsSync(appDist) ? 'production-capable' : 'dev-only',
    vaults: config.vaults.map((v) => ({ name: v.name, sensitive: !!v.sensitive })),
    projects: config.projects.map((p) => p.name),
    pty: ptyStatus(),
  });
});

// The fleet, read from the session notes bridge/bridge.py writes into the vault.
app.get('/api/sessions', getSessions);

// Boot probes: real counts off this machine.
app.get('/api/graph-count', getGraphCount);
app.get('/api/agents', getAgents);

// The server-owned terminal registry. The socket is /api/pty (upgrade below).
app.get('/api/pty/panes', getPanes);

// SSE over any session's transcript, including ones started outside Psyche, and
// two transcripts merged into one timeline (merged here so a conversation costs
// one stream, and rows are ordered by time rather than by socket scheduling).
app.get('/api/tail/:id', tailSession);
app.get('/api/converse', tailConversation);

// Start a background agent; continue a cold one. Never a synchronous `claude -p`.
app.post('/api/dispatch', postDispatch);
app.post('/api/resume', postResume);
app.get('/api/resume/:id', getResumeEligibility);

// Token meters for Claude Code, Antigravity and Grok. Every figure nobody
// measured is listed in the payload's `estimates[]`.
app.get('/api/tokens', getTokens);

// The queue, read-only: job files, presets, run receipts and the arming
// prerequisites. No route arms anything; see queue/ARM.md.
app.get('/api/queue', getQueue);

// The re-entry brief: what happened while you were away, read from the vault.
app.get('/api/anamnesis', getAnamnesis);

// The Ledger: everything awaiting a human decision, and the only route that
// edits an existing vault file — exact-string edits from an allowlist, each
// refused unless its receipt can be written first.
app.get('/api/ledger/pending', getPending);
app.get('/api/ledger/instruments', getInstruments);
app.get('/api/ledger/count', getLedgerCount);
app.post('/api/ledger/act', postAct);

// Siela, the living brain: the living-brain skill's reference starter, served as
// the placeholder until you build your own map (living-research-kit/living-brain).
const SIELA_STARTER = resolve(repoRoot, 'living-research-kit', 'living-brain', 'references', 'starter.html');
app.get('/api/siela/starter', (_req, res) => res.sendFile(SIELA_STARTER));

/* ------------------------------------------------------------- static ---- */
// Production: this server is the only daemon. It serves the built app.
if (existsSync(appDist)) {
  app.use(express.static(appDist));
  // SPA fallback for client-side routes; /api/* has already been handled above.
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(resolve(appDist, 'index.html')));
}

/* ----------------------------------------------------------------- ws ---- */
const server = createServer(app);

// Check 1 of "this machine only": another machine's connection never reaches HTTP.
server.prependListener('connection', (socket) => {
  if (!isLoopbackPeer(socket.remoteAddress)) socket.destroy();
});

/**
 * /api/pty — node-pty over ConPTY. The registry in pty.js owns the processes:
 * this socket is a viewport onto them, and closing it detaches rather than kills.
 */
const ptyWss = new WebSocketServer({ noServer: true });
ptyWss.on('connection', (ws) => handlePtyConnection(ws));

server.on('upgrade', (req, socket, head) => {
  // Upgrades bypass express, so checks 2 and 3 run again here.
  if (!fromThisMachine(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  if (pathname === '/api/pty') {
    ptyWss.handleUpgrade(req, socket, head, (ws) => ptyWss.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

server.listen(PORT, () => {
  const pty = ptyStatus();
  console.log(`psyche server  http://127.0.0.1:${PORT}`);
  console.log(`  health       http://127.0.0.1:${PORT}/api/health`);
  console.log(`  pty          ${pty.ok ? `ready · cap ${pty.cap}` : `UNAVAILABLE — ${pty.error}`}`);
  console.log(`  app dist     ${existsSync(appDist) ? appDist : '(not built — run pnpm build)'}`);
});

// A restart under `node --watch` must not leave orphaned ConPTY children.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
