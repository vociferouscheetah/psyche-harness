/**
 * test-terminals.js — the terminals gate: panes, tail, dispatch, multi-harness profiles & adapters.
 *
 * `test-pty.js` proves node-pty can spawn a process at all. This proves what the
 * terminals, tail, dispatch and profiles promise, against a real server on a real port:
 *
 *   1. SPAWN      a pty appears in the registry and echoes what you type
 *   2. DETACH     closing the socket does NOT kill it — the whole design rests here
 *   3. REATTACH   a second socket gets the pane back WITH its scrollback
 *   4. KILL       and only an explicit kill ends it
 *   5. CAP        the fifth pane is refused with a reason, not silently queued
 *   6. TAIL       SSE over a real transcript file backfills and says `ready`
 *   7. DISPATCH   the dry run reports the exact argv and spawns nothing
 *   8. RESUME     a warm session is refused; a cold one reports its argv
 *   9. HARNESSES  profiles, tiers, commandFor, and the transcript adapters
 *  10. LOOPBACK   another machine is dropped on accept; a foreign Host or Origin is refused
 *
 *   pnpm test:terminals
 */

import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir, stat } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { gate, sleep } from './test-lib.js';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, '..').replace(/\\/g, '/');
const PORT = Number(process.env.PSYCHE_TEST_PORT ?? 8917);
const BASE = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}/api/pty`;

const { ok, bad, assert, note, finish } = gate();

const json = async (path, init) => {
  const res = await fetch(BASE + path, init);
  return { status: res.status, body: await res.json() };
};

const post = (path, body) =>
  json(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/* ---------------------------------------------------------------- harness -- */

function connect() {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(WS);
    const frames = [];
    const waiters = [];

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      frames.push(msg);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].match(msg)) {
          waiters[i].resolve(msg);
          waiters.splice(i, 1);
        }
      }
    });

    ws.addEventListener('error', () => reject(new Error('websocket error')));
    ws.addEventListener('open', () =>
      resolvePromise({
        ws,
        frames,
        send: (obj) => ws.send(JSON.stringify(obj)),
        wait(match, ms = 8000) {
          const existing = frames.find(match);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error(`timeout waiting for frame`)), ms);
            waiters.push({
              match,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
            void rej;
          });
        },
        output: () => frames.filter((f) => f.t === 'd').map((f) => f.d).join(''),
        close: () =>
          new Promise((res) => {
            ws.addEventListener('close', () => res());
            ws.close();
          }),
      }),
    );
  });
}

async function waitFor(fn, ms = 10_000, every = 150) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if (await fn()) return true;
    } catch {
      /* keep trying */
    }
    await sleep(every);
  }
  return false;
}

async function newestTranscript() {
  const root = process.env.PSYCHE_PROJECTS || join(homedir(), '.claude', 'projects');
  let best = null;
  let dirs;
  try {
    dirs = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dir of dirs.filter((d) => d.isDirectory())) {
    let files;
    try {
      files = await readdir(join(root, dir.name));
    } catch {
      continue;
    }
    for (const file of files.filter((f) => /^[0-9a-f-]{36}\.jsonl$/i.test(f))) {
      const full = join(root, dir.name, file);
      try {
        const info = await stat(full);
        if (info.size > 2048 && (!best || info.mtimeMs > best.mtimeMs)) {
          best = { path: full, mtimeMs: info.mtimeMs, id: file.replace(/\.jsonl$/i, '') };
        }
      } catch {
        /* raced */
      }
    }
  }
  return best;
}

async function readSse(path, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const events = [];
  try {
    const res = await fetch(BASE + path, {
      headers: { accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      clearTimeout(timer);
      return { status: res.status, events, body: await res.text().catch(() => '') };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const name = /^event:\s*(.+)$/m.exec(block)?.[1]?.trim();
        const data = /^data:\s*(.+)$/m.exec(block)?.[1];
        if (name) {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            /* keep the raw */
          }
          events.push({ name, data: parsed });
        }
      }
    }
    return { status: res.status, events };
  } catch {
    return { status: 200, events };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ tests -- */

async function testPtyCycle() {
  console.log('\n\x1b[1m  spawn / detach / reattach / kill\x1b[0m');

  const marker = `PSYCHE_ECHO_${Date.now()}`;
  const paneId = `test-${Date.now().toString(36)}`;

  const a = await connect();
  await a.wait((m) => m.t === 'hello');
  a.send({ t: 'attach', pane: paneId, project: 'psyche', kind: 'shell', cols: 100, rows: 30, spawn: true });

  let attached;
  try {
    attached = await a.wait((m) => m.t === 'attached' && m.pane?.id === paneId);
  } catch {
    const err = a.frames.find((f) => f.t === 'err');
    bad('1. spawn', err ? `${err.code}: ${err.m}` : 'no attached frame');
    await a.close();
    return null;
  }
  assert(attached.pane.pid > 0, '1. spawn', `pid ${attached.pane.pid} · ${attached.pane.cwd}`);

  await sleep(700);
  a.send({ t: 'input', d: `echo ${marker}\r` });
  const echoed = await waitFor(async () => a.output().includes(marker), 12_000, 200);
  assert(echoed, '2. pty echoes input', echoed ? marker : `saw ${a.output().length} chars`);

  a.send({ t: 'input', d: 'set LGZ=VERDICT\r' });
  await sleep(400);
  a.send({
    t: 'input',
    d: 'if defined CLAUDE_CODE_CHILD_SESSION (echo %LGZ%:leaked) else (echo %LGZ%:clean)\r',
  });
  const verdictSeen = await waitFor(async () => /VERDICT:(leaked|clean)/.test(a.output()), 12_000, 200);
  const leaked = a.output().includes('VERDICT:leaked');
  assert(
    verdictSeen && !leaked,
    '2b. pane env scrubbed of Claude Code session lineage',
    !verdictSeen ? 'no verdict line seen' : leaked ? 'CLAUDE_CODE_CHILD_SESSION reached the pane' : 'markers absent in the pane',
  );

  await a.close();
  await sleep(600);
  const afterClose = await json('/api/pty/panes');
  const survivor = afterClose.body.panes.find((p) => p.id === paneId);
  assert(
    Boolean(survivor) && survivor.exited === false && survivor.clients === 0,
    '3. detach does not kill',
    survivor ? `pane alive, ${survivor.clients} clients, ${survivor.scrollback}b scrollback` : 'pane vanished',
  );

  const b = await connect();
  await b.wait((m) => m.t === 'hello');
  b.send({ t: 'attach', pane: paneId, cols: 100, rows: 30, spawn: false });
  const reattached = await b.wait((m) => m.t === 'attached' && m.pane?.id === paneId).catch(() => null);
  assert(Boolean(reattached), '4. reattach', reattached ? `replay=${reattached.replay}` : 'no attach');

  const replayed = await waitFor(async () => b.output().includes(marker), 6000, 150);
  assert(replayed, '5. scrollback replayed on reattach', replayed ? `${marker} found in replay` : 'marker missing');

  b.send({ t: 'kill', pane: paneId });
  const exit = await b.wait((m) => m.t === 'exit' && m.pane === paneId, 10_000).catch(() => null);
  assert(Boolean(exit), '6. kill terminates the pty', exit ? `exit code ${exit.code}` : 'no exit frame');

  b.send({ t: 'dispose', pane: paneId });
  await sleep(300);
  await b.close();
  return paneId;
}

async function testCap() {
  console.log('\n\x1b[1m  the four-pane cap\x1b[0m');

  const stamp = Date.now().toString(36);
  const ids = [1, 2, 3, 4, 5].map((n) => `cap-${stamp}-${n}`);
  const socket = await connect();
  const hello = await socket.wait((m) => m.t === 'hello');
  const cap = hello.cap ?? 4;

  const spawned = [];
  for (const id of ids.slice(0, cap)) {
    socket.send({ t: 'attach', pane: id, project: 'psyche', kind: 'shell', cols: 60, rows: 12, spawn: true });
    const res = await socket
      .wait((m) => (m.t === 'attached' && m.pane?.id === id) || (m.t === 'err' && m.pane === id), 12_000)
      .catch(() => null);
    if (res?.t === 'attached') spawned.push(id);
  }
  assert(spawned.length === cap, `7. ${cap} panes spawn`, `${spawned.length}/${cap} live`);

  const overflowId = ids[cap];
  socket.send({
    t: 'attach',
    pane: overflowId,
    project: 'psyche',
    kind: 'shell',
    cols: 60,
    rows: 12,
    spawn: true,
  });
  const refusal = await socket.wait((m) => m.t === 'err' && m.pane === overflowId, 8000).catch(() => null);
  assert(
    refusal?.code === 'CAP_REACHED',
    `8. pane ${cap + 1} refused with a reason`,
    refusal ? `${refusal.code}: ${refusal.m}` : 'no refusal frame',
  );

  for (const id of spawned) socket.send({ t: 'dispose', pane: id });
  await sleep(700);
  await socket.close();

  const cleaned = await waitFor(async () => (await json('/api/pty/panes')).body.live === 0, 8000, 250);
  assert(cleaned, '9. panes dispose cleanly', cleaned ? 'registry empty' : 'panes lingered');
}

async function testTail() {
  console.log('\n\x1b[1m  tail — SSE over a real transcript\x1b[0m');

  const transcript = await newestTranscript();
  if (!transcript) {
    note('10-15. tail', 'skipped — no Claude transcript on this machine');
    return;
  }

  const result = await readSse(`/api/tail/${transcript.id}?history=20`, 4500);
  const ready = result.events.find((e) => e.name === 'ready');
  const entries = result.events.filter((e) => e.name === 'entry');

  assert(Boolean(ready), '10. tail emits ready', ready ? `offset ${ready.data.offset}` : `status ${result.status}`);
  assert(entries.length > 0, '11. tail backfills rendered entries', `${entries.length} entries`);

  const shaped = entries.every((e) => e.data && typeof e.data.role === 'string' && typeof e.data.kind === 'string');
  assert(shaped, '12. entries are rendered-ready', shaped ? 'role + kind on every entry' : 'malformed entry');

  const toolUses = entries.filter((e) => e.data?.kind === 'tool-use');
  if (toolUses.length) {
    // A call with no arguments legitimately summarises to '' (toolSummary), so the text must exist, not be non-empty.
    const summarised = toolUses.every((e) => e.data.tool && typeof e.data.text === 'string');
    const first = toolUses[0].data;
    assert(summarised, '13. tool-use entries carry the tool and its summary', `${first.tool}: ${String(first.text).slice(0, 48)}`);
  } else {
    note('13. tool-use summaries', 'skipped — no tool use in the last 20 entries');
  }

  const missing = await json('/api/tail/00000000-0000-4000-8000-000000000000');
  assert(missing.status === 404, '14. unknown session 404s (never a hung stream)', `status ${missing.status}`);

  const badId = await json('/api/tail/not-a-uuid');
  assert(badId.status === 400, '15. malformed session id 400s', `status ${badId.status}`);
}

async function testDispatch() {
  console.log('\n\x1b[1m  dispatch + resume (dry run — nothing is launched)\x1b[0m');

  const dry = await post('/api/dispatch', {
    project: 'psyche',
    prompt: 'this prompt is never executed',
    mode: 'bg',
    dryRun: true,
  });
  const argv = dry.body.argv ?? [];
  assert(
    dry.body.ok === true && dry.body.dryRun === true && argv[0] === '--bg' && argv[1] === '-p',
    '16. dispatch dry run reports argv',
    `${dry.body.exe} ${argv.join(' ').slice(0, 60)}`,
  );
  assert(
    dry.body.cwd?.replace(/\\/g, '/').toLowerCase() === REPO.toLowerCase(),
    '17. dispatch resolves the project cwd',
    dry.body.cwd ?? '',
  );

  const before = (await json('/api/pty/panes')).body.total;
  const badProject = await post('/api/dispatch', { project: 'nope', prompt: 'x', mode: 'bg', dryRun: true });
  assert(badProject.status === 400, '18. unknown project refused', `status ${badProject.status}`);

  const syncMode = await post('/api/dispatch', { project: 'psyche', prompt: 'x', mode: 'sync', dryRun: true });
  assert(
    syncMode.status === 400 && /only "bg"/.test(syncMode.body.error ?? ''),
    '19. synchronous dispatch refused',
    syncMode.body.error?.slice(0, 60) ?? '',
  );

  const empty = await post('/api/dispatch', { project: 'psyche', prompt: '   ', mode: 'bg', dryRun: true });
  assert(empty.status === 400, '20. empty prompt refused', `status ${empty.status}`);
  assert(
    (await json('/api/pty/panes')).body.total === before,
    '21. dry run spawned nothing',
    `registry unchanged at ${before}`,
  );

  const transcript = await newestTranscript();
  if (!transcript) {
    note('22-24. resume guard', 'skipped — no Claude transcript on this machine');
    return;
  }

  const eligibility = await json(`/api/resume/${transcript.id}`);
  const idleMin = Math.round((eligibility.body.idleMs ?? 0) / 60000);
  assert(eligibility.status === 200, '22. resume eligibility readable', `idle ${idleMin}m`);

  const attempt = await post('/api/resume', {
    sessionId: transcript.id,
    prompt: 'this prompt is never executed',
    dryRun: true,
  });

  if (eligibility.body.eligible) {
    assert(
      attempt.body.ok === true && attempt.body.argv?.[0] === '--resume',
      '23. cold session resumable (dry run)',
      (attempt.body.argv ?? []).join(' ').slice(0, 60),
    );
  } else {
    assert(
      attempt.status === 409 && attempt.body.reason === 'session-fresh',
      '23. warm session refused with a reason',
      `${attempt.body.reason} · wait ${Math.ceil((attempt.body.waitMs ?? 0) / 60000)}m`,
    );
  }

  const ghost = await post('/api/resume', {
    sessionId: '00000000-0000-4000-8000-000000000000',
    prompt: 'x',
    dryRun: true,
  });
  assert(ghost.status === 404, '24. resume of an unknown session 404s', `status ${ghost.status}`);
}

async function testProbes() {
  console.log('\n\x1b[1m  boot probes\x1b[0m');
  const count = await json('/api/graph-count');
  assert(
    count.status === 200 && count.body.ok && count.body.notes === 3,
    '25. /api/graph-count counts the fixture vault (3 notes)',
    `${count.body.notes} notes in ${count.body.ms}ms`,
  );
  const agents = await json('/api/agents');
  assert(
    agents.status === 200 && agents.body.ok,
    '26. /api/agents probes the supervisor',
    `daemon ${agents.body.daemon} · ${agents.body.count} known`,
  );
}

async function testMultiHarness() {
  console.log('\n\x1b[1m  multi-harness profiles, tiers & transcript adapters\x1b[0m');
  const panesRes = await json('/api/pty/panes');
  const profiles = panesRes.body.profiles ?? [];
  const names = profiles.map((p) => p.name);
  assert(
    ['opus', 'fable', 'argon', 'grok', 'sonnet', 'flash', 'qwen', 'hermes', 'shell'].every((n) =>
      names.includes(n),
    ),
    '27. /api/pty/panes lists all 9 configured profiles',
    names.join(', '),
  );

  const argonProf = profiles.find((p) => p.name === 'argon');
  const flashProf = profiles.find((p) => p.name === 'flash');
  const qwenProf = profiles.find((p) => p.name === 'qwen');
  assert(
    argonProf?.tier === 'frontier' && flashProf?.tier === 'worker' && qwenProf?.tier === 'local',
    '28. profiles carry their permission tiers (frontier, worker, local)',
    `argon=${argonProf?.tier} · flash=${flashProf?.tier} · qwen=${qwenProf?.tier}`,
  );

  const ptyMod = await import('./src/pty.js');
  let cmdArgon = null;
  try {
    cmdArgon = ptyMod.commandFor('argon');
  } catch (err) {
    if (err.code !== 'NO_AGENT') throw err;
    note('29. commandFor("argon")', 'skipped — agy is not on PATH');
  }
  if (cmdArgon) {
    assert(
      cmdArgon.profile.tier === 'frontier' &&
        cmdArgon.args.includes('--model') &&
        cmdArgon.args.includes('gemini-4-argon-high') &&
        !cmdArgon.args.includes('--effort'),
      '29. commandFor("argon") builds agy argv without conflicting --effort flag',
      cmdArgon.args.join(' '),
    );
  }

  let badProfileCode = null;
  try {
    ptyMod.commandFor('nonexistent-profile');
  } catch (err) {
    badProfileCode = err.code;
  }
  assert(badProfileCode === 'BAD_PROFILE', '30. unknown profile throws BAD_PROFILE', String(badProfileCode));

  // 31-34 read this machine's own Antigravity and Grok sessions; with none on disk
  // there is nothing to resolve, which is a skip, not a failure.
  const txMod = await import('./src/transcripts.js');
  const adapterSessions = await txMod.listSessions({ includeClaude: false });
  const agySession = adapterSessions.find((s) => s.harness === 'agy');
  const grokSession = adapterSessions.find((s) => s.harness === 'grok');
  if (!Array.isArray(adapterSessions) || adapterSessions.length === 0) {
    note('31-34. non-Claude session adapters', 'skipped — no Antigravity or Grok sessions on this machine');
    return;
  }
  ok(
    '31. listSessions() discovers non-Claude harness sessions',
    `${adapterSessions.length} sessions (agy=${Boolean(agySession)}, grok=${Boolean(grokSession)})`,
  );

  if (agySession) {
    assert(
      agySession.autoTitled === true,
      '32. Antigravity sessions are flagged autoTitled: true',
      `${agySession.id.slice(0, 8)} · "${agySession.title.slice(0, 36)}"`,
    );
    const agyResume = await txMod.resumeArgv(agySession.id, 'continue');
    assert(
      agyResume.harness === 'agy' &&
        agyResume.argv[0] === '--conversation' &&
        agyResume.argv[1] === agySession.id,
      '33. resumeArgv(agyId) uses --conversation <id> -p <prompt>',
      agyResume.argv.join(' '),
    );
  }

  if (grokSession) {
    const grokResume = await txMod.resumeArgv(grokSession.id, 'continue');
    assert(
      grokResume.harness === 'grok' &&
        grokResume.argv[0] === '--resume' &&
        grokResume.argv[1] === grokSession.id,
      '34. resumeArgv(grokId) uses --resume <id> -p <prompt>',
      grokResume.argv.join(' '),
    );
  }
}

/* --------------------------------------------------------------- loopback -- */

const WS_UPGRADE = {
  connection: 'Upgrade',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
};

/**
 * Raw node:http, because fetch and the WebSocket client cannot forge Host or
 * Origin. Resolves the status the server answered (101 = upgrade accepted).
 */
function rawStatus(path, headers = {}, { host = '127.0.0.1' } = {}) {
  return new Promise((done) => {
    const req = request({ host, port: PORT, path, headers });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      done(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      done(res.statusCode);
    });
    req.on('error', (err) => done(err.code));
    req.end();
  });
}

/** Another machine, as near as one box gets: dial its own non-loopback address. */
function answerToAnotherAddress(address) {
  return new Promise((done) => {
    let connected = false;
    let bytes = 0;
    const sock = tcpConnect({ host: address, port: PORT }, () => {
      connected = true;
      sock.write(`GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: close\r\n\r\n`);
    });
    sock.on('data', (d) => (bytes += d.length));
    sock.on('error', () => {});
    sock.on('close', () => done({ connected, bytes }));
  });
}

async function testLoopbackOnly() {
  console.log('\n\x1b[1m  this machine only\x1b[0m');
  const names = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`];
  const viaName = await Promise.all(names.map((host) => rawStatus('/api/health', { host })));
  const viaV6 = await rawStatus('/api/health', {}, { host: '::1' });
  assert(
    viaName.every((s) => s === 200) && viaV6 === 200,
    '36. every loopback name is let in, over both stacks',
    `${viaName.join(' / ')} · ::1 peer ${viaV6}`,
  );

  const rebind = await rawStatus('/api/health', { host: `evil.example:${PORT}` });
  const lookalike = await rawStatus('/api/health', { host: `127.0.0.1.evil.example:${PORT}` });
  assert(
    rebind === 403 && lookalike === 403,
    '37. a foreign Host is refused (DNS rebinding)',
    `${rebind} / ${lookalike}`,
  );

  const foreign = await rawStatus('/api/health', { origin: 'https://evil.example' });
  const nullOrigin = await rawStatus('/api/health', { origin: 'null' });
  const vite = await rawStatus('/api/health', { origin: 'http://localhost:5177' });
  assert(
    foreign === 403 && nullOrigin === 403 && vite === 200,
    '38. a foreign or null Origin is refused; a loopback page on any port is not',
    `foreign ${foreign} · null ${nullOrigin} · vite ${vite}`,
  );

  const wsForeign = await rawStatus('/api/pty', { ...WS_UPGRADE, origin: 'https://evil.example' });
  const wsRebind = await rawStatus('/api/pty', { ...WS_UPGRADE, host: 'evil.example' });
  const wsOwn = await rawStatus('/api/pty', { ...WS_UPGRADE, origin: `http://127.0.0.1:${PORT}` });
  const wsBare = await rawStatus('/api/pty', WS_UPGRADE);
  assert(
    wsForeign === 403 && wsRebind === 403 && wsOwn === 101 && wsBare === 101,
    "39. /api/pty: a foreign page's socket is refused, the cockpit's own accepted",
    `foreign ${wsForeign} · rebind ${wsRebind} · own ${wsOwn} · no origin ${wsBare}`,
  );

  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i && !i.internal && i.family === 'IPv4');
  if (!lan) {
    note('40. another machine is dropped on accept', 'skipped — no non-loopback address here');
    return;
  }
  const seen = await answerToAnotherAddress(lan.address);
  assert(
    seen.connected && seen.bytes === 0,
    '40. another machine is dropped on accept, before a byte is answered',
    `${lan.address}: connected ${seen.connected}, ${seen.bytes} bytes back`,
  );
}

/* ------------------------------------------------------------------- main -- */

async function main() {
  console.log(`\n  psyche terminals gate — panes, tail, dispatch`);
  console.log(`  node ${process.version} · test server on :${PORT}\n`);

  // A vault and a config the gate owns: three notes, and this repo as project `psyche`.
  const fixture = mkdtempSync(join(tmpdir(), 'psyche-terminals-'));
  const vault = join(fixture, 'vault');
  mkdirSync(join(vault, 'Wiki'), { recursive: true });
  for (const n of ['a', 'b', 'c']) writeFileSync(join(vault, 'Wiki', `${n}.md`), `# ${n}\n`);
  const fixtureConfig = join(fixture, 'psyche.config.json');
  writeFileSync(
    fixtureConfig,
    JSON.stringify({ vaults: [{ name: 'vault', path: vault }], projects: [{ name: 'psyche', path: REPO }], serverPort: PORT }),
  );
  process.env.PSYCHE_CONFIG = fixtureConfig; // the in-process imports below read it too

  const server = spawn(process.execPath, [resolve(here, 'src', 'index.js')], {
    cwd: here,
    env: {
      ...process.env,
      PSYCHE_CONFIG: fixtureConfig,
      PSYCHE_PORT: String(PORT),
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDECODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => {
    serverLog += d;
  });
  server.stderr.on('data', (d) => {
    serverLog += d;
  });

  const up = await waitFor(async () => (await json('/api/health')).body.ok, 20_000, 250);
  if (!up) {
    console.error('  server never came up:\n' + serverLog);
    server.kill();
    process.exit(1);
  }

  const health = (await json('/api/health')).body;
  if (!health.pty?.ok) {
    console.error(`\n  node-pty is unavailable: ${health.pty?.error}`);
    console.error('  node-pty needs its native build: run `pnpm rebuild node-pty` (README, Troubleshooting).\n');
    server.kill();
    process.exit(1);
  }
  ok('0. server up with node-pty', `cap ${health.pty.cap} · ${health.projects.length} projects`);

  try {
    await testPtyCycle();
    await testCap();
    await testTail();
    await testDispatch();
    await testProbes();
    await testMultiHarness();
    await testLoopbackOnly();
  } catch (err) {
    bad('harness', String(err?.stack || err));
  }

  server.kill();
  await sleep(400);
  rmSync(fixture, { recursive: true, force: true });

  finish('terminals gate green — panes survive disconnect, tail streams, dispatch is wired.');
}

void main();
