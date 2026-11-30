/**
 * POST /api/dispatch — start a background agent.
 * POST /api/resume   — continue an existing session, but only if it is cold.
 *
 * Dispatch runs `claude --bg -p <prompt>` in a configured project directory.
 * `--bg` hands the session to the supervisor daemon and returns immediately, so
 * this is never a synchronous `claude -p` held open behind an HTTP request —
 * the browser gets whatever the daemon reported and the agent carries on
 * without us. The bridge picks it up on its next minute and it appears on the
 * fleet board like any other session.
 *
 * RESUME IS THE DANGEROUS ONE. Two writers on one session is a corrupted
 * transcript and two agents editing the same files with neither aware of the
 * other. The guard is ten minutes of measured silence — measured across the
 * session's subagent journals too, because a session driving a Task tool writes
 * nothing to its own transcript for minutes while being extremely busy. A fresh
 * session is refused with a 409 that says exactly how much longer to wait; the
 * refusal is information, not an error to be retried around.
 *
 * Resume resolves the session's owning harness (`claude`, `agy`, `grok`)
 * via `resumeArgv(sessionId, prompt)`:
 *   - claude: `claude --resume <id> -p <prompt>`
 *   - agy:    `agy --conversation <id> -p <prompt>`
 *   - grok:   `grok --resume <id> -p <prompt>`
 */

import { spawn } from 'node:child_process';
import { mkdirSync, createWriteStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { config, projectByName, repoRoot } from '../config.js';
import { claudeExe, spawnSpec, run, cwdExists, sessionEnv } from '../exec.js';
import {
  sessionActivity,
  sessionCwd,
  resumeArgv,
  isSessionId,
  IDLE_REQUIRED_MS,
} from '../transcripts.js';

const PROMPT_MAX = 100_000;
/** `--bg` returns as soon as the daemon has the job; it never needs a minute. */
const DISPATCH_TIMEOUT_MS = 60_000;

/** Detached resume output has nowhere to go but a file. Gitignored. */
const LOG_DIR = resolve(repoRoot, '.psyche', 'logs');

const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function isDryRun(req) {
  return (
    req.body?.dryRun === true ||
    req.query?.dry === '1' ||
    req.query?.dryRun === '1' ||
    process.env.PSYCHE_DRY_RUN === '1'
  );
}

function validPrompt(value) {
  if (typeof value !== 'string') return null;
  const prompt = value.trim();
  if (!prompt || prompt.length > PROMPT_MAX) return null;
  return prompt;
}

/* -------------------------------------------------------------- dispatch -- */

export async function postDispatch(req, res) {
  const body = req.body ?? {};
  const mode = String(body.mode ?? 'bg');

  if (mode !== 'bg') {
    res.status(400).json({
      ok: false,
      error: `mode "${mode}" is not supported — only "bg". A synchronous claude -p would hold this request open for the length of an agent turn.`,
    });
    return;
  }

  const prompt = validPrompt(body.prompt);
  if (!prompt) {
    res.status(400).json({ ok: false, error: `prompt must be a non-empty string under ${PROMPT_MAX} chars` });
    return;
  }

  const project = projectByName(String(body.project ?? ''));
  if (!project) {
    res.status(400).json({
      ok: false,
      error: `unknown project "${body.project}"`,
      known: config.projects.map((p) => p.name),
    });
    return;
  }
  if (!cwdExists(project.path)) {
    res.status(400).json({ ok: false, error: `project directory missing: ${project.path}` });
    return;
  }

  const exe = claudeExe();
  const args = ['--bg', '-p', prompt];
  if (typeof body.name === 'string' && body.name.trim()) args.push('-n', body.name.trim().slice(0, 80));
  if (typeof body.model === 'string' && /^[\w.-]{1,64}$/.test(body.model)) args.push('--model', body.model);

  if (isDryRun(req)) {
    res.json({
      ok: true,
      dryRun: true,
      exe: exe ?? '(claude not found on PATH)',
      argv: args,
      cwd: project.path,
      project: project.name,
      mode: 'bg',
    });
    return;
  }

  if (!exe) {
    res.status(503).json({ ok: false, error: 'claude CLI not found on PATH' });
    return;
  }

  const spec = spawnSpec(exe, args);
  const startedAt = Date.now();
  const result = await run(spec.file, spec.args, {
    cwd: project.path,
    timeout: DISPATCH_TIMEOUT_MS,
    env: sessionEnv(),
  });

  const stdout = result.stdout.trim();
  const reportedId = UUID_ANYWHERE.exec(`${stdout}\n${result.stderr}`)?.[0] ?? null;

  res.status(result.code === 0 ? 202 : 502).json({
    ok: result.code === 0,
    dryRun: false,
    project: project.name,
    cwd: project.path,
    mode: 'bg',
    argv: args,
    exitCode: result.code,
    timedOut: result.timedOut,
    elapsedMs: Date.now() - startedAt,
    stdout,
    stderr: result.stderr.trim(),
    sessionId: reportedId,
    spawnError: result.error,
  });
}

/* ---------------------------------------------------------------- resume -- */

export async function postResume(req, res) {
  const body = req.body ?? {};
  const sessionId = String(body.sessionId ?? '');

  if (!isSessionId(sessionId)) {
    res.status(400).json({ ok: false, error: 'sessionId must be a UUID' });
    return;
  }
  const prompt = validPrompt(body.prompt);
  if (!prompt) {
    res.status(400).json({ ok: false, error: `prompt must be a non-empty string under ${PROMPT_MAX} chars` });
    return;
  }

  const activity = await sessionActivity(sessionId);
  if (!activity) {
    res.status(404).json({ ok: false, error: 'no transcript on disk for that session', sessionId });
    return;
  }

  if (activity.idleMs < IDLE_REQUIRED_MS) {
    const waitMs = IDLE_REQUIRED_MS - activity.idleMs;
    res.status(409).json({
      ok: false,
      refused: true,
      reason: 'session-fresh',
      harness: activity.harness ?? 'claude',
      message:
        `Session ${sessionId} was active ${Math.round(activity.idleMs / 1000)}s ago. ` +
        `Resuming a warm session puts two writers on one transcript — the session and this ` +
        `dispatch would edit the same files with neither aware of the other. ` +
        `Wait ${Math.ceil(waitMs / 60000)} more minute(s), or open it in a terminal pane instead.`,
      idleMs: activity.idleMs,
      requiredIdleMs: IDLE_REQUIRED_MS,
      waitMs,
      lastActivity: activity.lastActivity,
      sidechainActive: activity.sidechainActive,
      sessionId,
    });
    return;
  }

  const cwd = (await sessionCwd(sessionId)) ?? repoRoot;
  const { harness, exe, argv: args } = await resumeArgv(sessionId, prompt);

  if (isDryRun(req)) {
    res.json({
      ok: true,
      dryRun: true,
      harness,
      exe: exe ?? `(${harness} not found on PATH)`,
      argv: args,
      cwd,
      sessionId,
      idleMs: activity.idleMs,
      lastActivity: activity.lastActivity,
    });
    return;
  }

  if (!exe) {
    res.status(503).json({ ok: false, error: `${harness} CLI not found on PATH`, harness });
    return;
  }
  if (!cwdExists(cwd)) {
    res.status(400).json({ ok: false, error: `session cwd no longer exists: ${cwd}` });
    return;
  }

  let logPath = null;
  let out = 'ignore';
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    logPath = join(LOG_DIR, `resume-${sessionId}-${Date.now()}.log`);
    out = createWriteStream(logPath, { flags: 'a' });
  } catch {
    logPath = null;
  }

  const spec = spawnSpec(exe, args);
  let child;
  try {
    child = spawn(spec.file, spec.args, {
      cwd,
      env: sessionEnv(),
      detached: true,
      windowsHide: true,
      stdio: ['ignore', out === 'ignore' ? 'ignore' : out, out === 'ignore' ? 'ignore' : out],
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: String(err?.message || err), argv: args, cwd });
    return;
  }
  child.on('error', () => {
    /* recorded in the log; the request has already been answered */
  });
  child.unref();

  res.status(202).json({
    ok: true,
    dryRun: false,
    harness,
    sessionId,
    cwd,
    argv: args,
    pid: child.pid ?? null,
    log: logPath ? logPath.replace(/\\/g, '/') : null,
    idleMs: activity.idleMs,
    lastActivity: activity.lastActivity,
  });
}

/** GET /api/resume/:id — "may I?", without doing it. Drives the UI affordance. */
export async function getResumeEligibility(req, res) {
  const sessionId = String(req.params.id ?? '');
  if (!isSessionId(sessionId)) {
    res.status(400).json({ ok: false, error: 'sessionId must be a UUID' });
    return;
  }
  const activity = await sessionActivity(sessionId);
  if (!activity) {
    res.status(404).json({ ok: false, error: 'no transcript on disk for that session', sessionId });
    return;
  }
  res.json({
    ok: true,
    sessionId,
    harness: activity.harness ?? 'claude',
    eligible: activity.idleMs >= IDLE_REQUIRED_MS,
    idleMs: activity.idleMs,
    requiredIdleMs: IDLE_REQUIRED_MS,
    waitMs: Math.max(0, IDLE_REQUIRED_MS - activity.idleMs),
    lastActivity: activity.lastActivity,
    sidechainActive: activity.sidechainActive,
  });
}
