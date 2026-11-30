/**
 * test-pty.js — the node-pty go/no-go gate.
 *
 * Spawns a real cmd.exe through ConPTY via node-pty, runs `echo`, and asserts the
 * marker comes back on the pty stream. If this fails, the Terminals page cannot
 * work — do not paper over it with child_process.
 *
 *   pnpm --filter @psyche/server test:pty
 *
 * node-pty's native binding is fetched on install because pnpm-workspace.yaml lists
 * it under allowBuilds; if it is still missing, see README, Troubleshooting.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MARKER = `PSYCHE_PTY_OK_${Date.now()}`;
const TIMEOUT_MS = 15_000;

function fail(msg, err) {
  console.error(`\n  FAIL  ${msg}`);
  if (err) console.error(String(err.stack || err));
  process.exit(1);
}

let pty;
try {
  pty = require('node-pty');
} catch (err) {
  fail('node-pty failed to load — its native binding is missing or ABI-mismatched.', err);
}

const shell = process.env.ComSpec || 'cmd.exe';
console.log(`  node    ${process.version}`);
console.log(`  shell   ${shell}`);

let term;
try {
  term = pty.spawn(shell, ['/c', `echo ${MARKER}`], {
    name: 'xterm-color',
    cols: 80,
    rows: 30,
    cwd: process.cwd(),
    env: process.env,
    useConpty: true,
  });
} catch (err) {
  fail('pty.spawn threw — ConPTY unavailable.', err);
}

console.log(`  pid     ${term.pid}`);

let buffer = '';
const timer = setTimeout(() => {
  fail(`timed out after ${TIMEOUT_MS}ms without seeing the marker. Saw: ${JSON.stringify(buffer.slice(0, 400))}`);
}, TIMEOUT_MS);

term.onData((data) => {
  buffer += data;
});

term.onExit(({ exitCode }) => {
  clearTimeout(timer);
  // The echoed command line itself contains the marker, so require the *output*
  // occurrence: cmd /c echoes nothing but the result, but ConPTY may repaint.
  const hits = buffer.split(MARKER).length - 1;
  if (hits < 1) {
    fail(`marker not found in pty output (exit ${exitCode}). Saw: ${JSON.stringify(buffer.slice(0, 400))}`);
  }
  if (typeof term.pid !== 'number' || term.pid <= 0) {
    fail('pty reported no pid — this was not a real process.');
  }
  console.log(`  output  ${JSON.stringify(buffer.replace(/\r?\n/g, '\\n').slice(0, 120))}`);
  console.log(`  marker  found ${hits}x, exit code ${exitCode}`);
  console.log('\n  PASS  node-pty spawns cmd.exe over ConPTY and streams output. Terminals are go.\n');
  process.exit(0);
});
