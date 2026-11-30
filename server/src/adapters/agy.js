/**
 * adapters/agy.js — Antigravity (`agy`) transcript & session adapter.
 *
 * Reads `conversation_summaries.db` (via Node's built-in `node:sqlite`,
 * filtering `step_count=0` and `0001-01-01` junk rows) and
 * `brain/<id>/.system_generated/logs/transcript.jsonl` across both
 * `~/.gemini/antigravity-cli` and `~/.gemini/antigravity`.
 *
 * - Maps `workspace_uris` (with `parent_conversation_id` inheritance) to
 *   `psyche.config.json` projects.
 * - Uses `status` (`CASCADE_RUN_STATUS_RUNNING`) + `not_fully_idle` for liveness.
 * - Flags Gemini titles with `autoTitled: true` so the Fleet UI distinguishes
 *   model-guessed titles from human names.
 * - Resumes via `agy --conversation <id> -p <prompt>`.
 */

import { stat } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agentExe } from '../exec.js';
import { config } from '../config.js';
import { readTailText, isSessionId } from './claude.js';

const TEXT_MAX = 4000;
const SUMMARY_MAX = 200;

/**
 * Return the list of Antigravity base directories (`~/.gemini/antigravity-cli`,
 * `~/.gemini/antigravity`), or derive from `PSYCHE_GEMINI_BRAIN_DIR` when a test
 * overrides the brain root.
 */
export function agyBaseDirs() {
  if (process.env.PSYCHE_GEMINI_BRAIN_DIR) {
    return process.env.PSYCHE_GEMINI_BRAIN_DIR
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((brainDir) => dirname(resolve(brainDir)));
  }
  const home = homedir();
  return [
    join(home, '.gemini', 'antigravity-cli'),
    join(home, '.gemini', 'antigravity'),
  ];
}

export function agyBrainDirs() {
  if (process.env.PSYCHE_GEMINI_BRAIN_DIR) {
    return process.env.PSYCHE_GEMINI_BRAIN_DIR
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((d) => resolve(d));
  }
  return agyBaseDirs().map((b) => join(b, 'brain'));
}

export function decodeWorkspaceUri(uri) {
  if (!uri || typeof uri !== 'string') return '';
  try {
    const stripped = uri.replace(/^file:\/\/\/?/i, '');
    const decoded = decodeURIComponent(stripped).replace(/\\/g, '/').replace(/\/+$/, '');
    // Normalize lowercase drive letter `c:/dev` -> `C:/dev`
    return decoded.replace(/^([a-z]):\//, (_, d) => `${d.toUpperCase()}:/`);
  } catch {
    return '';
  }
}

export function matchConfiguredProject(cwd) {
  if (!cwd) return { project: '', cwd: '' };
  const norm = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const lower = norm.toLowerCase();
  const sorted = [...(config.projects || [])].sort((a, b) => b.path.length - a.path.length);
  for (const p of sorted) {
    const pNorm = p.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (lower === pNorm || lower.startsWith(`${pNorm}/`)) {
      return { project: p.name, cwd: norm };
    }
  }
  return { project: norm.split('/').pop() || '', cwd: norm };
}

function parseTimestampIso(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('0001-01-01')) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const dbFileCache = new Map();

function dbStamp(dbPath) {
  try {
    const s = statSync(dbPath);
    const walPath = `${dbPath}-wal`;
    const wal = existsSync(walPath) ? statSync(walPath) : null;
    return `${s.mtimeMs}:${s.size}:${wal ? `${wal.mtimeMs}:${wal.size}` : '0'}`;
  } catch {
    return null;
  }
}

export function readDbRows() {
  const byId = new Map();
  for (const base of [...agyBaseDirs(), ...agyBrainDirs()]) {
    const dbPath = join(base, 'conversation_summaries.db');
    if (!existsSync(dbPath)) continue;
    const stamp = dbStamp(dbPath);
    const cached = stamp ? dbFileCache.get(dbPath) : null;
    if (cached && cached.stamp === stamp) {
      for (const r of cached.rows) {
        if (r && r.conversation_id && !byId.has(r.conversation_id)) {
          byId.set(r.conversation_id, r);
        }
      }
      continue;
    }
    let db;
    try {
      db = new DatabaseSync(dbPath, { open: true, readOnly: true });
      const rows = db
        .prepare('SELECT * FROM conversation_summaries')
        .all()
        .map((r) => (r ? { ...r, _base: base } : r));
      if (stamp) dbFileCache.set(dbPath, { stamp, rows });
      for (const r of rows) {
        if (r && r.conversation_id && !byId.has(r.conversation_id)) {
          byId.set(r.conversation_id, r);
        }
      }
    } catch {
      /* corrupt or locked DB; skip */
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }
  return byId;
}

function resolveRowCwd(row, byId) {
  let uris = [];
  try {
    uris = JSON.parse(row.workspace_uris || '[]');
  } catch {
    uris = [];
  }
  if ((!Array.isArray(uris) || uris.length === 0) && row.parent_conversation_id) {
    const parent = byId.get(row.parent_conversation_id);
    if (parent) {
      try {
        uris = JSON.parse(parent.workspace_uris || '[]');
      } catch {
        uris = [];
      }
    }
  }
  const first = Array.isArray(uris) && uris.length > 0 ? decodeWorkspaceUri(uris[0]) : '';
  return first;
}

export async function listSessions() {
  const byId = readDbRows();
  const out = [];
  for (const row of byId.values()) {
    const stepCount = Number(row.step_count ?? 0);
    if (stepCount <= 0) continue;
    const lastActivity = parseTimestampIso(row.last_modified_time);
    if (!lastActivity) continue;

    const rawCwd = resolveRowCwd(row, byId);
    const { project, cwd } = matchConfiguredProject(rawCwd);
    const live =
      !row.killed &&
      (row.status === 'CASCADE_RUN_STATUS_RUNNING' || Boolean(Number(row.not_fully_idle)));
    const startedAt = parseTimestampIso(row.last_user_input_time) ?? lastActivity;
    const rawTitle = String(row.title || row.preview || '').trim();

    out.push({
      id: row.conversation_id,
      harness: 'agy',
      project,
      cwd,
      title: rawTitle || `(gemini ${row.conversation_id.slice(0, 8)})`,
      autoTitled: true,
      turns: stepCount,
      startedAt,
      lastActivity,
      live,
      status: live ? 'live' : 'idle',
    });
  }
  out.sort((a, b) => String(b.lastActivity).localeCompare(String(a.lastActivity)));
  return out;
}

export async function findTranscript(sessionId) {
  if (!isSessionId(sessionId)) return null;
  for (const brainDir of agyBrainDirs()) {
    const candidate = join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function sessionActivity(sessionId) {
  const path = await findTranscript(sessionId);
  if (!path) return null;

  let mtimeMs = 0;
  let size = 0;
  try {
    const info = await stat(path);
    mtimeMs = info.mtimeMs;
    size = info.size;
  } catch {
    return null;
  }

  const byId = readDbRows();
  const row = byId.get(sessionId);
  const dbRunning =
    row &&
    !row.killed &&
    (row.status === 'CASCADE_RUN_STATUS_RUNNING' || Boolean(Number(row.not_fully_idle)));
  const dbModifiedMs = row ? Date.parse(String(row.last_modified_time || '')) : 0;

  const lastActivityMs = Math.max(
    mtimeMs,
    Number.isFinite(dbModifiedMs) ? dbModifiedMs : 0,
    dbRunning ? Date.now() : 0,
  );

  return {
    sessionId,
    harness: 'agy',
    path,
    size,
    mtimeMs,
    sidechainMs: 0,
    lastActivityMs,
    lastActivity: new Date(lastActivityMs).toISOString(),
    idleMs: Math.max(0, Date.now() - lastActivityMs),
    sidechainActive: Boolean(dbRunning),
  };
}

export async function sessionCwd(sessionId) {
  const byId = readDbRows();
  const row = byId.get(sessionId);
  if (row) {
    const cwd = resolveRowCwd(row, byId);
    if (cwd) return cwd;
  }
  const path = await findTranscript(sessionId);
  if (!path) return null;
  try {
    const { text } = await readTailText(path, 64 * 1024);
    const m = /([A-Za-z]:[\\/][^\s"'<>]+?)(?:[\\/](?:src|server|app|package\.json|CMakeLists\.txt))/.exec(text);
    if (m) return m[1].replace(/\\/g, '/');
  } catch {
    /* ignore */
  }
  return null;
}

export function resumeArgv(sessionId, prompt) {
  return {
    harness: 'agy',
    exe: agentExe('agy'),
    argv: ['--conversation', sessionId, '-p', prompt],
  };
}

function squeeze(value, limit) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

function extractUserRequest(content) {
  const str = String(content ?? '');
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(str);
  return m ? m[1].trim() : str.trim();
}

export function renderAgyRecord(record) {
  if (!record || typeof record !== 'object') return [];
  const ts = typeof record.created_at === 'string' ? record.created_at : null;
  const uuid = record.step_index != null ? `step-${record.step_index}` : null;
  const base = { ts, uuid, sidechain: false };

  if (record.type === 'USER_INPUT') {
    const text = squeeze(extractUserRequest(record.content), TEXT_MAX);
    if (!text) return [];
    return [{ ...base, role: 'user', kind: 'text', text, model: null }];
  }

  if (record.type === 'PLANNER_RESPONSE') {
    const rows = [];
    if (typeof record.thinking === 'string' && record.thinking.trim()) {
      rows.push({
        ...base,
        role: 'assistant',
        kind: 'thinking',
        text: squeeze(record.thinking, TEXT_MAX),
        model: null,
      });
    }
    if (typeof record.content === 'string' && record.content.trim()) {
      rows.push({
        ...base,
        role: 'assistant',
        kind: 'text',
        text: squeeze(record.content, TEXT_MAX),
        model: null,
      });
    }
    if (Array.isArray(record.tool_calls)) {
      for (const tc of record.tool_calls) {
        if (!tc || typeof tc !== 'object') continue;
        const name = String(tc.name ?? 'tool');
        const args = tc.args ?? tc.arguments ?? tc.input ?? {};
        const argPreview =
          typeof args === 'string'
            ? squeeze(args, SUMMARY_MAX)
            : squeeze(
                args.CommandLine ?? args.Path ?? args.query ?? JSON.stringify(args),
                SUMMARY_MAX,
              );
        rows.push({
          ...base,
          role: 'assistant',
          kind: 'tool-use',
          tool: name,
          text: argPreview,
          toolUseId: tc.id ?? null,
          model: null,
        });
      }
    }
    return rows;
  }

  if (record.type === 'GENERIC' && typeof record.content === 'string' && record.content.trim()) {
    return [
      {
        ...base,
        role: 'tool',
        kind: 'tool-result',
        text: squeeze(record.content, SUMMARY_MAX * 3),
        toolUseId: null,
        isError: record.status === 'ERROR',
      },
    ];
  }

  return [];
}
