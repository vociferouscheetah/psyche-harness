/**
 * adapters/claude.js — Claude Code transcript adapter.
 *
 * Reads `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` and its subagent
 * sidechains.
 */

import { readdir, stat, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentExe } from '../exec.js';
import { config } from '../config.js';

export function projectsRoot() {
  return process.env.PSYCHE_PROJECTS || join(homedir(), '.claude', 'projects');
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TAIL_BYTES = 256 * 1024;
const TEXT_MAX = 4000;
const SUMMARY_MAX = 200;

const pathCache = new Map();
const cwdCache = new Map();

export function isSessionId(id) {
  return typeof id === 'string' && UUID_RE.test(id);
}

export async function projectDirs() {
  const root = projectsRoot();
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => join(root, e.name));
  } catch {
    return [];
  }
}

export async function findTranscript(sessionId) {
  if (!isSessionId(sessionId)) return null;
  const cached = pathCache.get(sessionId);
  if (cached && existsSync(cached)) return cached;

  for (const dir of await projectDirs()) {
    const candidate = join(dir, `${sessionId}.jsonl`);
    if (existsSync(candidate)) {
      pathCache.set(sessionId, candidate);
      return candidate;
    }
  }
  return null;
}

async function newestMtimeMs(dir) {
  let newest = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return newest;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtimeMs(full));
    } else if (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json')) {
      try {
        newest = Math.max(newest, (await stat(full)).mtimeMs);
      } catch {
        /* raced with a delete; ignore */
      }
    }
  }
  return newest;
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

  const sidechainDir = path.replace(/\.jsonl$/i, '');
  const sidechainMs = existsSync(sidechainDir) ? await newestMtimeMs(sidechainDir) : 0;

  const lastActivityMs = Math.max(mtimeMs, sidechainMs);
  return {
    sessionId,
    harness: 'claude',
    path,
    size,
    mtimeMs,
    sidechainMs,
    lastActivityMs,
    lastActivity: new Date(lastActivityMs).toISOString(),
    idleMs: Math.max(0, Date.now() - lastActivityMs),
    sidechainActive: sidechainMs > mtimeMs,
  };
}

export async function readTailText(path, bytes = TAIL_BYTES) {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const length = size - start;
    if (length <= 0) return { text: '', size, truncatedHead: false };
    const buf = Buffer.allocUnsafe(length);
    await handle.read(buf, 0, length, start);
    let text = buf.toString('utf8');
    const truncatedHead = start > 0;
    if (truncatedHead) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return { text, size, truncatedHead };
  } finally {
    await handle.close();
  }
}

export async function sessionCwd(sessionId, knownStat = null) {
  const path = await findTranscript(sessionId);
  if (!path) return null;
  let info = knownStat;
  if (!info) {
    try {
      info = await stat(path);
    } catch {
      return null;
    }
  }
  const hit = cwdCache.get(path);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
    return hit.cwd;
  }
  let text;
  try {
    ({ text } = await readTailText(path, 96 * 1024));
  } catch {
    return null;
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj && typeof obj.cwd === 'string' && obj.cwd) {
      const cwd = obj.cwd.replace(/\\/g, '/');
      cwdCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, cwd });
      return cwd;
    }
  }
  cwdCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, cwd: null });
  return null;
}

export function resumeArgv(sessionId, prompt) {
  return {
    harness: 'claude',
    exe: agentExe('claude'),
    argv: ['--resume', sessionId, '-p', prompt],
  };
}

function matchProject(cwd) {
  if (!cwd) return '';
  const norm = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const sorted = [...(config.projects || [])].sort((a, b) => b.path.length - a.path.length);
  for (const p of sorted) {
    const pNorm = p.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (norm === pNorm || norm.startsWith(`${pNorm}/`)) return p.name;
  }
  return norm.split('/').pop() || '';
}

export async function listSessions() {
  const dirs = await projectDirs();
  const out = [];
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      const id = e.name.replace(/\.jsonl$/i, '');
      if (!isSessionId(id)) continue;
      const full = join(dir, e.name);
      pathCache.set(id, full);
      try {
        const info = await stat(full);
        const lastActivity = info.mtime.toISOString();
        const live = Date.now() - info.mtimeMs < 120_000;
        const cwd = (await sessionCwd(id, info)) || '';
        out.push({
          id,
          harness: 'claude',
          project: matchProject(cwd) || dir.split(/[\\/]/).pop() || '',
          cwd,
          title: `(claude ${id.slice(0, 8)})`,
          autoTitled: false,
          turns: null,
          startedAt: info.birthtime ? info.birthtime.toISOString() : lastActivity,
          lastActivity,
          live,
          status: live ? 'live' : 'idle',
        });
      } catch {
        continue;
      }
    }
  }
  return out;
}

/* --------------------------------------------------------------- rendering -- */

function squeeze(value, limit) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

const TOOL_HINTS = [
  'command',
  'file_path',
  'notebook_path',
  'path',
  'pattern',
  'query',
  'url',
  'prompt',
  /* `message` is what one agent SAYS to another (SendMessage, and any tool
     shaped like it). Without it the row falls through to the key-name fallback
     ("to, message, summary"): a conversation view shows that a message was
     sent and none of its words. */
  'message',
  'description',
  'skill',
  'subagent_type',
  'old_string',
];

export function toolSummary(_name, input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of TOOL_HINTS) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return squeeze(value, SUMMARY_MAX);
    if (Array.isArray(value) && value.length) return squeeze(value.join(' '), SUMMARY_MAX);
  }
  const keys = Object.keys(input);
  return keys.length ? squeeze(`${keys.slice(0, 4).join(', ')}`, SUMMARY_MAX) : '';
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (typeof b === 'string') return b;
        if (b && typeof b === 'object' && typeof b.text === 'string') return b.text;
        if (b && typeof b === 'object' && b.type) return `[${b.type}]`;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

export function renderClaudeRecord(record) {
  if (!record || typeof record !== 'object') return [];
  const ts = typeof record.timestamp === 'string' ? record.timestamp : null;
  const uuid = typeof record.uuid === 'string' ? record.uuid : null;
  const sidechain = record.isSidechain === true;
  const base = { ts, uuid, sidechain };

  const type = record.type;

  if (type === 'ai-title' && record.aiTitle) {
    return [{ ...base, role: 'meta', kind: 'title', text: squeeze(record.aiTitle, 200) }];
  }

  if (type !== 'user' && type !== 'assistant') return [];

  const message = record.message;
  if (!message || typeof message !== 'object') return [];
  const role = message.role === 'assistant' ? 'assistant' : 'user';
  const model = typeof message.model === 'string' ? message.model : null;
  const content = message.content;

  if (typeof content === 'string') {
    const text = squeeze(content, TEXT_MAX);
    if (!text) return [];
    if (role === 'user' && /^<(command-name|local-command|system-reminder)/.test(text)) return [];
    return [{ ...base, role, kind: 'text', text, model }];
  }

  if (!Array.isArray(content)) return [];

  const rows = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    switch (block.type) {
      case 'text': {
        const text = squeeze(block.text, TEXT_MAX);
        if (text) rows.push({ ...base, role, kind: 'text', text, model });
        break;
      }
      case 'thinking':
      case 'redacted_thinking': {
        const text = squeeze(block.thinking ?? '', TEXT_MAX);
        rows.push({ ...base, role: 'assistant', kind: 'thinking', text, model });
        break;
      }
      case 'tool_use':
      case 'server_tool_use': {
        const name = String(block.name ?? 'tool');
        rows.push({
          ...base,
          role: 'assistant',
          kind: 'tool-use',
          tool: name,
          text: toolSummary(name, block.input),
          toolUseId: block.id ?? null,
          model,
        });
        break;
      }
      case 'tool_result': {
        const text = squeeze(resultText(block.content), SUMMARY_MAX * 3);
        rows.push({
          ...base,
          role: 'tool',
          kind: 'tool-result',
          text,
          toolUseId: block.tool_use_id ?? null,
          isError: block.is_error === true,
        });
        break;
      }
      case 'image':
        rows.push({ ...base, role, kind: 'text', text: '[image]' });
        break;
      default:
        break;
    }
  }
  return rows;
}
