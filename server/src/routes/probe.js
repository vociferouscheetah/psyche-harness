/**
 * The boot probes. Everything the BIOS sequence types out has to be a fact read
 * off this machine at that moment, never a number made up for the screen.
 *
 *   GET /api/graph-count — how many notes are actually in the vault
 *   GET /api/agents      — is the supervisor daemon up, and what does it hold
 *
 * `graph-count` walks directory entries only. It never opens a note, which is
 * how it stays honest about `Raw/` being immutable: it counts the vault, it does
 * not read it.
 */

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../config.js';
import { claudeExe, spawnSpec, run } from '../exec.js';

/** Directories that are machinery, not knowledge. */
const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules', '__pycache__', '.venv']);

/** A vault walk is ~2k stat-free readdir entries; a minute of cache is plenty. */
const COUNT_TTL_MS = 60_000;
const AGENTS_TTL_MS = 10_000;
const AGENTS_TIMEOUT_MS = 12_000;

let countCache = { at: 0, payload: null };
let agentsCache = { at: 0, payload: null };

async function countMarkdown(root) {
  const perTop = new Map();
  let notes = 0;
  let files = 0;
  let dirs = 0;

  async function walk(dir, top) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirs += 1;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), top ?? entry.name);
      } else if (entry.isFile()) {
        files += 1;
        if (entry.name.toLowerCase().endsWith('.md')) {
          notes += 1;
          const bucket = top ?? '(root)';
          perTop.set(bucket, (perTop.get(bucket) ?? 0) + 1);
        }
      }
    }
  }

  await walk(root, null);
  const folders = Object.fromEntries([...perTop.entries()].sort((a, b) => b[1] - a[1]));
  return { notes, files, dirs, folders };
}

/** GET /api/graph-count */
export async function getGraphCount(_req, res) {
  const now = Date.now();
  if (countCache.payload && now - countCache.at < COUNT_TTL_MS) {
    res.json({ ...countCache.payload, cached: true });
    return;
  }

  const vault = config.vaults[0];
  if (!vault) {
    res.status(500).json({ ok: false, error: 'no vault configured in psyche.config.json' });
    return;
  }

  const startedAt = now;
  let counted;
  try {
    counted = await countMarkdown(vault.path);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err), vault: vault.name });
    return;
  }

  const payload = {
    ok: true,
    vault: vault.name,
    path: vault.path,
    ...counted,
    ms: Date.now() - startedAt,
  };
  countCache = { at: now, payload };
  res.json({ ...payload, cached: false });
}

/**
 * GET /api/agents — a probe, not a supervisor. `claude agents --json --all` is
 * optional by contract: absent CLI, timeout, or non-JSON output all collapse to
 * `daemon: "down"` with `ok: true`, exactly as bridge.py treats it. A quiet
 * machine must not render as a broken one.
 */
export async function getAgents(_req, res) {
  const now = Date.now();
  if (agentsCache.payload && now - agentsCache.at < AGENTS_TTL_MS) {
    res.json({ ...agentsCache.payload, cached: true });
    return;
  }

  const exe = claudeExe();
  if (!exe) {
    const payload = { ok: true, daemon: 'absent', reason: 'claude CLI not on PATH', count: 0, agents: [] };
    agentsCache = { at: now, payload };
    res.json({ ...payload, cached: false });
    return;
  }

  const spec = spawnSpec(exe, ['agents', '--json', '--all']);
  const result = await run(spec.file, spec.args, { timeout: AGENTS_TIMEOUT_MS });

  let agents = [];
  let daemon = 'down';
  let reason = null;

  if (result.code !== 0) {
    reason = result.timedOut ? 'probe timed out' : `exit ${result.code}`;
  } else {
    const start = result.stdout.indexOf('[');
    if (start < 0) {
      reason = 'no JSON array in output';
    } else {
      try {
        const parsed = JSON.parse(result.stdout.slice(start));
        if (Array.isArray(parsed)) {
          daemon = 'up';
          agents = parsed
            .filter((r) => r && typeof r === 'object')
            .map((r) => ({
              id: r.id ?? r.sessionId ?? null,
              sessionId: r.sessionId ?? null,
              name: typeof r.name === 'string' ? r.name.slice(0, 120) : null,
              state: r.state ?? r.status ?? null,
              kind: r.kind ?? (r.pid ? 'interactive' : 'background'),
              cwd: typeof r.cwd === 'string' ? r.cwd.replace(/\\/g, '/') : null,
              startedAt: r.startedAt ?? null,
            }));
        } else {
          reason = 'output was not an array';
        }
      } catch {
        reason = 'output was not valid JSON';
      }
    }
  }

  const payload = {
    ok: true,
    daemon,
    reason,
    count: agents.length,
    running: agents.filter((a) => String(a.state ?? '').toLowerCase() === 'running').length,
    agents,
  };
  agentsCache = { at: now, payload };
  res.json({ ...payload, cached: false });
}
