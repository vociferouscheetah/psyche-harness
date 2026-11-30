/**
 * transcripts.js — one facade over the three harness adapters (`adapters/claude.js`,
 * `adapters/agy.js`, `adapters/grok.js`). Exports `IDLE_REQUIRED_MS`, `isSessionId`,
 * `readTailText`, `findTranscriptWithHarness`, `sessionActivity`, `sessionCwd`,
 * `resumeArgv`, `listSessions` and `renderRecordForHarness`.
 */

import * as claude from './adapters/claude.js';
import * as agy from './adapters/agy.js';
import * as grok from './adapters/grok.js';

export const IDLE_REQUIRED_MS = 10 * 60 * 1000;
export const isSessionId = claude.isSessionId;
export const readTailText = claude.readTailText;

const ADAPTERS = [
  { name: 'claude', mod: claude },
  { name: 'agy', mod: agy },
  { name: 'grok', mod: grok },
];

/**
 * Locate `<sessionId>` across all three harnesses (`claude` -> `agy` -> `grok`).
 * Returns `{ path, harness }` or `null`.
 */
export async function findTranscriptWithHarness(sessionId) {
  if (!isSessionId(sessionId)) return null;
  for (const { name, mod } of ADAPTERS) {
    const path = await mod.findTranscript(sessionId);
    if (path) return { path, harness: name };
  }
  return null;
}

/**
 * Last-activity for a session across any harness (`claude`, `agy`, `grok`),
 * including Claude subagent sidechains and Antigravity active status.
 */
export async function sessionActivity(sessionId) {
  if (!isSessionId(sessionId)) return null;
  for (const { mod } of ADAPTERS) {
    const act = await mod.sessionActivity(sessionId);
    if (act) return act;
  }
  return null;
}

export async function sessionCwd(sessionId) {
  if (!isSessionId(sessionId)) return null;
  for (const { mod } of ADAPTERS) {
    const cwd = await mod.sessionCwd(sessionId);
    if (cwd) return cwd;
  }
  return null;
}

/**
 * Build the resume command (`{ harness, exe, argv }`) for the harness that owns
 * `sessionId`: the one holding its transcript, else the one listing it (Antigravity
 * and Grok list a session before its transcript exists), else `claude`.
 */
export async function resumeArgv(sessionId, prompt) {
  const hit = await findTranscriptWithHarness(sessionId);
  const id = String(sessionId).toLowerCase();
  const harness =
    hit?.harness ?? (await listSessions()).find((s) => String(s.id).toLowerCase() === id)?.harness ?? 'claude';
  const entry = ADAPTERS.find((a) => a.name === harness) ?? ADAPTERS[0];
  return entry.mod.resumeArgv(sessionId, prompt);
}

/**
 * List sessions from the non-bridged harnesses (`agy` and `grok`), or all
 * harnesses when `includeClaude = true`.
 */
export async function listSessions({ includeClaude = false } = {}) {
  const lists = await Promise.all([
    includeClaude ? claude.listSessions() : Promise.resolve([]),
    agy.listSessions(),
    grok.listSessions(),
  ]);
  return lists
    .flat()
    .sort((a, b) => String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')));
}

export function renderRecordForHarness(record, harness = 'claude') {
  if (harness === 'agy') return agy.renderAgyRecord(record);
  if (harness === 'grok') return grok.renderGrokRecord(record);
  return claude.renderClaudeRecord(record);
}
