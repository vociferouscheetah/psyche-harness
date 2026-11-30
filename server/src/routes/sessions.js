/**
 * GET /api/sessions — the fleet, read from the vault + multi-harness adapters.
 *
 * `bridge/bridge.py` writes one markdown note per session into
 * `Wiki/sessions/live/`; direct adapter reads from Antigravity (`adapters/agy.js`)
 * and Grok (`adapters/grok.js`) add theirs, so every harness on the machine
 * appears on the Fleet board with its liveness, project attribution, and
 * `autoTitled` flag.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { config } from '../config.js';
import { listSessions as listAdapterSessions } from '../transcripts.js';
import { obsidianUri, readFrontmatter } from '../vault.js';

/** Vault-relative home of the bridge's notes. Must match bridge.py. */
export const LIVE_REL = 'Wiki/sessions/live';

/** Serving a 60-second poller; a short TTL keeps a chatty client from re-reading on every keystroke. */
const CACHE_TTL_MS = 2000;
const ADAPTER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
let cache = { at: 0, payload: null };

function vaultRoot() {
  const vault = config.vaults[0];
  return vault?.path ?? null;
}

async function readFleet() {
  const root = vaultRoot();
  if (!root) return { ok: false, error: 'no vault configured in psyche.config.json' };

  const dir = join(root, ...LIVE_REL.split('/'));
  let entries = [];
  let bridged = true;
  try {
    entries = await readdir(dir);
  } catch {
    bridged = false;
    entries = [];
  }

  const sessions = [];
  const seenIds = new Set();

  for (const name of entries.filter((n) => n.endsWith('.md'))) {
    const file = join(dir, name);
    let front;
    let mtime;
    try {
      const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      front = readFrontmatter(text).front;
      mtime = info.mtime.toISOString();
    } catch {
      continue;
    }
    if (front.kind !== 'session-record') continue;

    const id = front.session_id ?? name.replace(/\.md$/, '');
    seenIds.add(id);
    const harness = front.harness ?? 'claude';
    const notePath = posix.join(LIVE_REL, name);
    sessions.push({
      id,
      harness,
      title: front.title ?? '(untitled session)',
      autoTitled: front.auto_titled === true || harness === 'agy',
      turns: front.turns != null ? Number(front.turns) || 0 : null,
      project: front.project ?? '',
      status: front.status ?? 'idle',
      live: (front.status ?? 'idle') === 'live',
      started: front.started ?? null,
      lastActivity: front.last_activity ?? null,
      sessionKind: front.session_kind ?? harness,
      cwd: front.cwd ?? '',
      notePath,
      noteUri: obsidianUri(root, notePath),
      noteMtime: mtime,
    });
  }

  // Merge recent Antigravity (`agy`) and Grok (`grok`) sessions from their adapters.
  try {
    const cutoffMs = Date.now() - ADAPTER_WINDOW_MS;
    const direct = await listAdapterSessions({ includeClaude: false });
    for (const s of direct) {
      if (!s?.id || seenIds.has(s.id)) continue;
      const lastMs = s.lastActivity ? Date.parse(s.lastActivity) : 0;
      if (!s.live && Number.isFinite(lastMs) && lastMs < cutoffMs) continue;
      seenIds.add(s.id);
      sessions.push({
        id: s.id,
        harness: s.harness,
        title: s.title,
        autoTitled: Boolean(s.autoTitled),
        turns: s.turns ?? null,
        project: s.project ?? '',
        status: s.status ?? (s.live ? 'live' : 'idle'),
        live: Boolean(s.live),
        started: s.startedAt ?? null,
        lastActivity: s.lastActivity ?? null,
        sessionKind: s.harness,
        cwd: s.cwd ?? '',
        notePath: '',
        noteUri: '',
        noteMtime: s.lastActivity ?? '',
      });
    }
  } catch {
    /* adapter errors must never break the Fleet readout */
  }

  sessions.sort((a, b) => String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? '')));
  return {
    ok: true,
    sessions,
    count: sessions.length,
    live: sessions.filter((s) => s.status === 'live').length,
    source: LIVE_REL,
    bridged,
  };
}

/** The fleet, through the same short cache the route uses — for the routes
    that need to know what is live without opening a second reader. */
export async function fleet() {
  const now = Date.now();
  if (cache.payload && now - cache.at < CACHE_TTL_MS) return { ...cache.payload, cached: true };
  const payload = await readFleet();
  if (payload.ok) cache = { at: now, payload };
  return { ...payload, cached: false };
}

export async function getSessions(_req, res) {
  const payload = await fleet();
  res.status(payload.ok ? 200 : 500).json(payload);
}
