/**
 * adapters/grok.js — Grok CLI (`grok`) session & transcript adapter.
 *
 * Walks `~/.grok/sessions/<encoded-cwd>/<session-id>/` (override via
 * `PSYCHE_GROK_SESSIONS_DIR`), reading `summary.json`, `signals.json`, and
 * `updates.jsonl` / `chat_history.jsonl` per `~/.grok/docs/user-guide/17-sessions.md`.
 * Resumes via `grok --resume <id> -p <prompt>`.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentExe } from '../exec.js';
import { isSessionId } from './claude.js';
import { matchConfiguredProject } from './agy.js';

const TEXT_MAX = 4000;
const SUMMARY_MAX = 200;

const jsonFileCache = new Map();

export async function readCachedJson(filePath) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return null;
  }
  const hit = jsonFileCache.get(filePath);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
    return hit.value;
  }
  try {
    const value = JSON.parse(await readFile(filePath, 'utf8'));
    jsonFileCache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, value });
    return value;
  } catch {
    return null;
  }
}

export function grokSessionsRoot() {
  return process.env.PSYCHE_GROK_SESSIONS_DIR
    ? resolve(process.env.PSYCHE_GROK_SESSIONS_DIR)
    : join(homedir(), '.grok', 'sessions');
}

async function sessionDirs() {
  const root = grokSessionsRoot();
  let cwdDirs;
  try {
    cwdDirs = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d1 of cwdDirs) {
    if (!d1.isDirectory()) continue;
    const p1 = join(root, d1.name);
    let sessEntries;
    try {
      sessEntries = await readdir(p1, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d2 of sessEntries) {
      if (!d2.isDirectory()) continue;
      out.push({ id: d2.name, dir: join(p1, d2.name), encodedCwd: d1.name });
    }
  }
  return out;
}

export async function findSessionDir(sessionId) {
  if (!isSessionId(sessionId)) return null;
  const all = await sessionDirs();
  const hit = all.find((s) => s.id.toLowerCase() === sessionId.toLowerCase());
  return hit ? hit.dir : null;
}

export async function findTranscript(sessionId) {
  const dir = await findSessionDir(sessionId);
  if (!dir) return null;
  const updates = join(dir, 'updates.jsonl');
  if (existsSync(updates)) return updates;
  const chat = join(dir, 'chat_history.jsonl');
  if (existsSync(chat)) return chat;
  return null;
}

export async function listSessions() {
  const dirs = await sessionDirs();
  const out = [];
  for (const { id, dir } of dirs) {
    const summaryPath = join(dir, 'summary.json');
    const summary = await readCachedJson(summaryPath);
    if (!summary) continue;
    try {
      const signals = await readCachedJson(join(dir, 'signals.json'));
      const rawCwd = String(summary?.info?.cwd || summary?.git_root_dir || '').replace(/\\/g, '/');
      const { project, cwd } = matchConfiguredProject(rawCwd);
      const lastActivity = summary.last_active_at || summary.updated_at || summary.created_at || null;
      const startedAt = summary.created_at || lastActivity;
      const lastMs = lastActivity ? Date.parse(lastActivity) : 0;
      const live = Number.isFinite(lastMs) && Date.now() - lastMs < 120_000;
      const title =
        summary.session_summary ||
        summary.generated_title ||
        summary.last_turn_summary ||
        `(grok ${id.slice(0, 8)})`;
      const turns = Number(signals?.turnCount ?? summary?.next_trace_turn ?? 0) || 0;

      out.push({
        id: summary?.info?.id || id,
        harness: 'grok',
        project,
        cwd,
        title,
        autoTitled: summary.title_is_manual !== true,
        turns,
        startedAt,
        lastActivity,
        live,
        status: live ? 'live' : 'idle',
      });
    } catch {
      continue;
    }
  }
  out.sort((a, b) => String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')));
  return out;
}

export async function sessionActivity(sessionId) {
  const dir = await findSessionDir(sessionId);
  if (!dir) return null;
  const transcriptPath = await findTranscript(sessionId);
  if (!transcriptPath) return null;

  let mtimeMs = 0;
  let size = 0;
  for (const fn of ['updates.jsonl', 'chat_history.jsonl', 'summary.json', 'usage.json']) {
    const fp = join(dir, fn);
    try {
      const info = await stat(fp);
      if (fp === transcriptPath) size = info.size;
      mtimeMs = Math.max(mtimeMs, info.mtimeMs);
    } catch {
      /* ignore missing file */
    }
  }
  if (!mtimeMs) return null;

  return {
    sessionId,
    harness: 'grok',
    path: transcriptPath,
    size,
    mtimeMs,
    sidechainMs: 0,
    lastActivityMs: mtimeMs,
    lastActivity: new Date(mtimeMs).toISOString(),
    idleMs: Math.max(0, Date.now() - mtimeMs),
    sidechainActive: false,
  };
}

export async function sessionCwd(sessionId) {
  const dir = await findSessionDir(sessionId);
  if (!dir) return null;
  try {
    const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'));
    const cwd = summary?.info?.cwd || summary?.git_root_dir;
    return cwd ? String(cwd).replace(/\\/g, '/') : null;
  } catch {
    return null;
  }
}

export function resumeArgv(sessionId, prompt) {
  return {
    harness: 'grok',
    exe: agentExe('grok'),
    argv: ['--resume', sessionId, '-p', prompt],
  };
}

function squeeze(value, limit) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

export function renderGrokRecord(record) {
  if (!record || typeof record !== 'object') return [];

  // Format 1: updates.jsonl (`params.update.sessionUpdate`)
  if (record.params?.update) {
    const ts =
      typeof record.timestamp === 'number'
        ? new Date(record.timestamp * 1000).toISOString()
        : null;
    const u = record.params.update;
    const base = { ts, uuid: u.prompt_id ?? null, sidechain: false };
    const kind = u.sessionUpdate;

    if (kind === 'user_message_chunk' && u.content?.text) {
      return [{ ...base, role: 'user', kind: 'text', text: squeeze(u.content.text, TEXT_MAX), model: null }];
    }
    if (kind === 'agent_message_chunk' && u.content?.text) {
      return [{ ...base, role: 'assistant', kind: 'text', text: squeeze(u.content.text, TEXT_MAX), model: null }];
    }
    if (kind === 'tool_call') {
      return [
        {
          ...base,
          role: 'assistant',
          kind: 'tool-use',
          tool: String(u.title || u.tool_name || 'tool'),
          text: squeeze(u.raw_input ? JSON.stringify(u.raw_input) : '', SUMMARY_MAX),
          toolUseId: u.tool_call_id ?? null,
          model: null,
        },
      ];
    }
    if (kind === 'session_recap' && u.summary) {
      return [{ ...base, role: 'meta', kind: 'title', text: squeeze(u.summary, TEXT_MAX) }];
    }
    return [];
  }

  // Format 2: chat_history.jsonl (`type: 'user' | 'assistant' | 'reasoning'`)
  if (record.type === 'user' || record.type === 'assistant') {
    const role = record.type;
    const content = record.content;
    if (typeof content === 'string') {
      const text = squeeze(content, TEXT_MAX);
      return text ? [{ ts: null, uuid: null, sidechain: false, role, kind: 'text', text, model: null }] : [];
    }
    if (Array.isArray(content)) {
      const texts = content
        .map((c) => (typeof c?.text === 'string' ? c.text : ''))
        .filter((t) => t && !t.startsWith('<user_info>') && !t.startsWith('<system-reminder>'));
      const joined = squeeze(texts.join('\n'), TEXT_MAX);
      return joined ? [{ ts: null, uuid: null, sidechain: false, role, kind: 'text', text: joined, model: null }] : [];
    }
  }
  if (record.type === 'reasoning' && Array.isArray(record.summary)) {
    const text = squeeze(record.summary.map((s) => s?.text || '').join(' '), TEXT_MAX);
    return text
      ? [{ ts: null, uuid: record.id ?? null, sidechain: false, role: 'assistant', kind: 'thinking', text, model: null }]
      : [];
  }

  return [];
}
