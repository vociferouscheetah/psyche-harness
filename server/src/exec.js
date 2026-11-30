/**
 * exec.js — finding agent CLIs (`claude`, `agy`, `grok`, `hermes`) on Windows,
 * and running them without a console flash.
 *
 * `which claude` can resolve to a bare, extension-less shim under
 * `~/.local/bin`; the thing that actually runs is `claude.exe` beside it. ConPTY
 * and `child_process.execFile` both need the *real* image, not the shim, so this
 * walks PATH itself applying PATHEXT rather than trusting a single lookup.
 *
 * If the resolved file is a `.cmd`/`.bat`, it is not directly executable — it has
 * to go through `cmd.exe /c`. `spawnSpec()` returns whichever shape is correct so
 * that callers never have to care.
 */

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, extname } from 'node:path';
import { homedir } from 'node:os';

const IS_WINDOWS = process.platform === 'win32';

/** Directories we search before PATH — where the installer actually puts it. */
const EXTRA_DIRS = IS_WINDOWS ? [join(homedir(), '.local', 'bin')] : [];

/** Prefer a real image over a shim: .exe/.com first, then the script wrappers. */
const EXT_ORDER = IS_WINDOWS ? ['.exe', '.com', '.cmd', '.bat', ''] : [''];

const cache = new Map();

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Absolute path to an executable, or null. Results are cached for the life of
 * the process — PATH does not change under a running daemon.
 */
export function which(name) {
  if (cache.has(name)) return cache.get(name);

  let found = null;
  if (isAbsolute(name) && isFile(name)) {
    found = name;
  } else {
    const dirs = [...EXTRA_DIRS, ...String(process.env.PATH || '').split(delimiter)];
    outer: for (const dir of dirs) {
      if (!dir) continue;
      for (const ext of EXT_ORDER) {
        const candidate = join(dir, name + ext);
        if (isFile(candidate)) {
          found = candidate;
          break outer;
        }
      }
    }
  }
  cache.set(name, found);
  return found;
}

/** Resolve any harness CLI binary (`claude`, `agy`, `grok`, `hermes`) on PATH, or null. */
export function agentExe(name = 'claude') {
  return which(name);
}

/** The Claude Code CLI, or null if it is not installed on this machine. */
export function claudeExe() {
  return agentExe('claude');
}

/**
 * Normalise "run this program with these args" into something both `pty.spawn`
 * and `child_process` accept. A `.cmd` shim cannot be exec'd directly on
 * Windows; it must be handed to the command processor.
 */
export function spawnSpec(exe, args = []) {
  const ext = extname(exe).toLowerCase();
  if (IS_WINDOWS && (ext === '.cmd' || ext === '.bat')) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/c', exe, ...args], shimmed: true };
  }
  return { file: exe, args: [...args], shimmed: false };
}

/**
 * Promise wrapper over execFile that never rejects on a non-zero exit — a CLI
 * that fails is data, not an exception. Only a spawn failure sets `error`.
 */
export function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', ...opts },
      (error, stdout, stderr) => {
        resolve({
          ok: !error || typeof error.code === 'number',
          code: error && typeof error.code === 'number' ? error.code : error ? null : 0,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          error: error && typeof error.code !== 'number' ? String(error.message) : null,
          timedOut: Boolean(error && error.killed),
        });
      },
    );
    child.on('error', () => {
      /* handled by the callback */
    });
  });
}

export const cwdExists = (p) => Boolean(p) && existsSync(p);

/**
 * Environment for a child that must be a TOP-LEVEL claude session.
 *
 * A daemon (re)started from inside a Claude Code session inherits that session's
 * lineage markers, and `claude` reads CLAUDE_CODE_CHILD_SESSION as "I am a nested
 * child — stop saving transcripts". The Fleet board, the bridge, tail and resume
 * all read those transcripts, so a marker-tainted pane is a session Psyche is
 * blind to. A pane (or a dispatched agent) is the user's own first-class session
 * no matter who started the daemon, so the lineage is scrubbed at every spawn that
 * runs — or can run — `claude`. Config-style CLAUDE_CODE_* limits are left alone
 * on purpose; only identity/lineage is dropped.
 */
const SESSION_LINEAGE = [
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_PID',
];

export function sessionEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of SESSION_LINEAGE) delete env[key];
  return env;
}
