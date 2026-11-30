/**
 * providers/gemini.js — Antigravity (`agy`) / Gemini meter provider for /api/tokens.
 *
 * - Reads compact `~/.gemini/antigravity{,-cli}/brain/<id>/.system_generated/logs/transcript.jsonl`
 *   (override via `PSYCHE_GEMINI_BRAIN_DIR`; never `transcript_full.jsonl`).
 * - Caches parsed per-conversation summaries by `(id, mtimeMs, size)`.
 * - Counts usage on every record that carries it: PLANNER_RESPONSE, and CHECKPOINT (the separate
 *   summarising call made when a conversation's context is compacted, ~2% of all tokens).
 * - Normalizes `<USER_SETTINGS_CHANGE>` inline model changes (`Gemini 4 Argon (High)` -> `gemini-4-argon-high`).
 * - Prices per `(date, model)` at Google's list rates (see GEMINI_RATES), Claude models served inside
 *   Antigravity at Anthropic's, cache reads at the cached rate and cache writes at $0 (implicit caching).
 * - Folds daily per-model totals into `.psyche/gemini-usage-ledger.json` (`PSYCHE_GEMINI_USAGE_LEDGER`)
 *   with monotonic max-per-(day, model) upserts so deleted brains never shrink all-time totals.
 * - Attributes conversations via `conversation_summaries.db` `workspace_uris` (with parent inheritance),
 *   then tool-call path prefix, then `(unattributed)` — never `last_conversations.json`.
 * - Keeps `quota.fiveHour` and `quota.sevenDay` null (`official: false`) and out of `estimates[]`,
 *   while marking `daily[].costUsd`, `projects[].costUsd`, `allTime.cost`, and `burn.*` in `estimates[]`.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config, repoRoot } from '../../config.js';
import { agyBrainDirs, decodeWorkspaceUri, matchConfiguredProject, readDbRows } from '../../adapters/agy.js';
import { emptyPayload, isoWeek, num, rateFor, readLedger, upsertLedger, writeLedger } from './claude.js';

const HISTORY_DAYS = Number(process.env.PSYCHE_TOKENS_DAYS ?? 30);
const RATE_CARD_DATE = '2026-11-30 · aistudio.google.com/docs/pricing, Standard tier';

function geminiLedgerPath() {
  return process.env.PSYCHE_GEMINI_USAGE_LEDGER ?? join(repoRoot, '.psyche', 'gemini-usage-ledger.json');
}

/**
 * Google's list prices, USD per 1M tokens, Standard tier: [input, output, cached input].
 * Read from https://aistudio.google.com/docs/pricing on 2026-11-30. Output INCLUDES thinking
 * tokens (the page says so, and output_tokens per visible character runs ~2x higher on
 * records that carry thinking). Every Gemini 4 row reads "Implicit caching only
 * (explicit caching is not supported)": there is no cache-write charge, a prefix is billed
 * once as ordinary input and then read back at the cached rate. A date-split row prices a day
 * on or before `until` at `before`, and every later day at `after`.
 */
const GEMINI_RATES = [
  { match: /argon|carbon/, until: '2026-11-30', before: [2, 10, 0.1], after: [4, 20, 0.2] },
  { match: /neon/, rate: [3, 15, 0.15] },
  { match: /hydrogen/, rate: [1.5, 7.5, 0.075] },
  { match: /flash/, until: '2026-12-31', before: [0.75, 3.75, 0.075], after: [1.5, 7.5, 0.15] },
];

export function geminiRateFor(model, date = '2026-10-24') {
  const m = String(model || '').toLowerCase();
  // Antigravity also serves Claude; those turns cost what Anthropic charges for them.
  if (m.startsWith('claude')) {
    const c = rateFor(m.replace(/\./g, '-'));
    return c && { input: c.input, output: c.output, cacheRead: c.input * 0.1, write5m: c.input * 1.25, write1h: c.input * 2 };
  }
  const row = GEMINI_RATES.find((r) => r.match.test(m));
  if (!row) return null;
  const [input, output, cacheRead] = row.rate ?? (!date || date <= row.until ? row.before : row.after);
  return { input, output, cacheRead, write5m: 0, write1h: 0 };
}

export function normalizeGeminiModelName(raw) {
  if (!raw || typeof raw !== 'string') return 'gemini-4-argon-high';
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[()]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  return clean || 'gemini-4-argon-high';
}

function priceTokens(counts, model, date) {
  const rate = geminiRateFor(model, date);
  if (!rate) return null;
  const input = ((counts.inputTokens || 0) / 1e6) * rate.input;
  const output = ((counts.outputTokens || 0) / 1e6) * rate.output;
  const read = ((counts.cacheReadTokens || 0) / 1e6) * rate.cacheRead;
  const write = ((counts.cacheCreationTokens || 0) / 1e6) * rate.write5m;
  // An estimated write is already inside input, priced at 1x; only a premium is owed on it
  // (Claude's 1.25x for a 5-minute write; Gemini 4 writes owe nothing).
  const premium = ((counts.cacheWriteEstTokens || 0) / 1e6) * Math.max(0, rate.write5m - rate.input);
  return Math.round((input + output + read + write + premium) * 1e6) / 1e6;
}

/** (id) -> { mtimeMs, size, summary } */
const parsedBrainCache = new Map();

function loadDbWorkspaces() {
  return readDbRows();
}

function resolveDbProject(id, rowsById) {
  const row = rowsById.get(id);
  if (!row) return null;
  let uris = [];
  try {
    uris = JSON.parse(row.workspace_uris || '[]');
  } catch {
    uris = [];
  }
  if ((!Array.isArray(uris) || !uris.length) && row.parent_conversation_id) {
    const parent = rowsById.get(row.parent_conversation_id);
    if (parent) {
      try {
        uris = JSON.parse(parent.workspace_uris || '[]');
      } catch {
        uris = [];
      }
    }
  }
  if (!Array.isArray(uris) || !uris.length) return null;
  const decoded = decodeWorkspaceUri(uris[0]);
  if (!decoded) return null;
  const matched = matchConfiguredProject(decoded);
  if (!matched.project) return null;
  const cfgHit = (config.projects || []).find((p) => p.name === matched.project);
  return {
    project: matched.project,
    path: cfgHit ? cfgHit.path : matched.cwd,
    known: Boolean(cfgHit),
  };
}

function sniffPathProject(pathHint) {
  if (!pathHint) return null;
  const matched = matchConfiguredProject(pathHint);
  if (!matched.project) return null;
  const cfgHit = (config.projects || []).find((p) => p.name === matched.project);
  if (!cfgHit) return null;
  return { project: cfgHit.name, path: cfgHit.path, known: true };
}

async function parseBrainTranscript(id, filePath, mtimeMs, size) {
  const cached = parsedBrainCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.summary;
  }

  const text = await readFile(filePath, 'utf8');
  let currentModel = 'gemini-4-argon-high';
  let firstDate = null;
  let lastActivity = null;
  let pathHint = null;
  let messages = 0;
  let prevCacheRead = null;
  const turns = [];

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let rec;
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const createdAt = typeof rec.created_at === 'string' ? rec.created_at : null;
    if (createdAt) {
      if (!firstDate) firstDate = createdAt.slice(0, 10);
      if (!lastActivity || createdAt > lastActivity) lastActivity = createdAt;
    }

    if (rec.type === 'USER_INPUT' && typeof rec.content === 'string') {
      messages += 1;
      const m = /(?:Model Selection|Model changed)[`']?\s+from\s+.+?\s+to\s+([^.\n<]+(?:\.\d+[^.\n<]*)?)/i.exec(rec.content);
      if (m) {
        currentModel = normalizeGeminiModelName(m[1]);
      }
    }

    if (rec.type === 'PLANNER_RESPONSE') {
      messages += 1;
      if (typeof rec.model === 'string' && rec.model.trim()) {
        currentModel = normalizeGeminiModelName(rec.model);
      }
      if (!pathHint && Array.isArray(rec.tool_calls)) {
        for (const tc of rec.tool_calls) {
          const p = tc?.args?.Path ?? tc?.args?.file_path ?? tc?.input?.Path;
          if (typeof p === 'string' && /^[A-Za-z]:[\\/]/.test(p)) {
            pathHint = p;
            break;
          }
        }
      }
    }

    // Usage rides on PLANNER_RESPONSE and on CHECKPOINT, the summarising call that
    // compacts a long conversation: any record carrying token fields was a billed call.
    const u = rec.usage ?? rec.token_usage ?? rec;
    const inputTokens = num(u.input_tokens) ?? 0;
    const outputTokens = num(u.output_tokens) ?? 0;
    const cacheReadTokens = num(u.cache_read_tokens) ?? 0;
    const cacheCreationTokens = num(u.cache_creation_tokens) ?? 0;
    const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
    if (totalTokens > 0) {
      const at = createdAt ?? new Date(mtimeMs).toISOString();
      // No record logs a cache WRITE, so it is estimated: the cached prefix growing between
      // consecutive calls is what the previous call left behind, and is credited to it.
      // A conversation's last write is never seen, so this undercounts slightly. The tokens
      // are part of input already billed: shown beside the totals, never added in.
      if (prevCacheRead !== null && turns.length) {
        turns[turns.length - 1].cacheWriteEstTokens += Math.max(0, cacheReadTokens - prevCacheRead);
      }
      prevCacheRead = cacheReadTokens;
      const cacheWriteEstTokens = 0;
      turns.push({
        at,
        atMs: Date.parse(at) || mtimeMs,
        date: at.slice(0, 10),
        model: currentModel,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreationTokens,
        cacheWriteEstTokens,
        totalTokens,
      });
    }
  }

  const summary = {
    id,
    firstDate,
    lastActivity: lastActivity ?? new Date(mtimeMs).toISOString(),
    pathHint,
    messages,
    turns,
  };
  parsedBrainCache.set(filePath, { mtimeMs, size, summary });
  return summary;
}

export async function collectGemini() {
  const startedAt = Date.now();
  const payload = emptyPayload('gemini');
  payload.quota.plan = 'Antigravity (subscription)';
  payload.quota.tier = 'subscription (no utilization API)';
  payload.quota.capture.install.why = 'Antigravity CLI has no statusline rate-limit endpoint';
  payload.effort = {
    title: 'Model suffix sets the effort on Antigravity',
    levels: ['low', 'medium', 'high'],
    body:
      'On agy 1.4.7, suffixed model names like gemini-4-argon-high already bake in the reasoning level; ' +
      'passing --effort alongside a suffixed model is rejected as a conflict, and max is not supported.',
    flag: 'agy --model <gemini-4-argon-high|gemini-3.8-flash-high>',
  };

  const override = process.env.PSYCHE_GEMINI_BRAIN_DIR;
  if (override && override.trim().toLowerCase() === 'none') {
    payload.tools = [
      {
        name: 'agy-brain-reader',
        call: 'brain/*/.system_generated/logs/transcript.jsonl',
        available: false,
        via: 'disabled',
        argv: null,
        ms: 0,
        error: 'PSYCHE_GEMINI_BRAIN_DIR=none',
      },
    ];
    payload.generatedAt = new Date().toISOString();
    payload.ms = Date.now() - startedAt;
    return payload;
  }

  const brainDirs = agyBrainDirs();
  const dbRows = loadDbWorkspaces();
  const conversations = [];
  const seenIds = new Set();

  for (const bDir of brainDirs) {
    let entries;
    try {
      entries = await readdir(bDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || seenIds.has(e.name)) continue;
      const tp = join(bDir, e.name, '.system_generated', 'logs', 'transcript.jsonl');
      let info;
      try {
        info = await stat(tp);
      } catch {
        continue;
      }
      seenIds.add(e.name);
      try {
        const parsed = await parseBrainTranscript(e.name, tp, info.mtimeMs, info.size);
        if (parsed.turns.length > 0) conversations.push(parsed);
      } catch {
        continue;
      }
    }
  }

  // Group by (date, model)
  const dayMap = new Map();
  const projectBuckets = new Map();
  let unattributed = 0;
  let totalMessages = 0;
  let cacheWriteEst = 0;
  const writePremium = new Map(); // model -> { m5, h1 } USD owed on estimated writes
  const fiveHourCutoff = Date.now() - 5 * 3600_000;
  const activeBlockTurns = [];

  for (const conv of conversations) {
    totalMessages += conv.messages;
    const projMeta =
      resolveDbProject(conv.id, dbRows) ??
      sniffPathProject(conv.pathHint) ?? { project: '(unattributed)', path: '', known: false };
    if (projMeta.project === '(unattributed)') unattributed += 1;

    let pBucket = projectBuckets.get(projMeta.project);
    if (!pBucket) {
      pBucket = {
        project: projMeta.project,
        path: projMeta.path,
        known: projMeta.known,
        sessions: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        lastActivity: null,
        topSession: null,
        topSessionCost: -1,
        notePath: null,
        noteUri: null,
      };
      projectBuckets.set(projMeta.project, pBucket);
    }
    pBucket.sessions += 1;
    if (!pBucket.lastActivity || conv.lastActivity > pBucket.lastActivity) {
      pBucket.lastActivity = conv.lastActivity;
    }

    let convCost = 0;
    for (const t of conv.turns) {
      const tCost = priceTokens(t, t.model, t.date) ?? 0;
      convCost += tCost;
      cacheWriteEst += t.cacheWriteEstTokens;
      const wr = t.cacheWriteEstTokens ? geminiRateFor(t.model, t.date) : null;
      if (wr && wr.write5m > wr.input) {
        const p = writePremium.get(t.model) ?? { m5: 0, h1: 0 };
        p.m5 += (t.cacheWriteEstTokens / 1e6) * (wr.write5m - wr.input);
        p.h1 += (t.cacheWriteEstTokens / 1e6) * (wr.write1h - wr.input);
        writePremium.set(t.model, p);
      }
      pBucket.totalTokens += t.totalTokens;
      pBucket.inputTokens += t.inputTokens;
      pBucket.outputTokens += t.outputTokens;
      pBucket.costUsd += tCost;

      let dEntry = dayMap.get(t.date);
      if (!dEntry) {
        dEntry = {
          period: t.date,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          models: new Set(),
          byModel: new Map(),
        };
        dayMap.set(t.date, dEntry);
      }
      dEntry.inputTokens += t.inputTokens;
      dEntry.outputTokens += t.outputTokens;
      dEntry.cacheReadTokens += t.cacheReadTokens;
      dEntry.cacheCreationTokens += t.cacheCreationTokens;
      dEntry.totalTokens += t.totalTokens;
      dEntry.costUsd += tCost;
      dEntry.models.add(t.model);

      let mb = dEntry.byModel.get(t.model);
      if (!mb) {
        mb = { modelName: t.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
        dEntry.byModel.set(t.model, mb);
      }
      mb.inputTokens += t.inputTokens;
      mb.outputTokens += t.outputTokens;
      mb.cacheReadTokens += t.cacheReadTokens;
      mb.cacheCreationTokens += t.cacheCreationTokens;

      if (t.atMs >= fiveHourCutoff) {
        activeBlockTurns.push({ ...t, costUsd: tCost });
      }
    }

    if (convCost > pBucket.topSessionCost) {
      pBucket.topSessionCost = convCost;
      pBucket.topSession = conv.id;
    }
  }

  // Upsert into .psyche/gemini-usage-ledger.json
  const ledger = await readLedger(geminiLedgerPath());
  const dailyForLedger = [...dayMap.values()].map((d) => ({
    period: d.period,
    modelBreakdowns: [...d.byModel.values()],
  }));
  if (upsertLedger(ledger, dailyForLedger)) {
    await writeLedger(geminiLedgerPath(), ledger);
  }

  // Build daily & weekly arrays
  const fullDaily = [...dayMap.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((d) => ({
      date: d.period,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      cacheCreationTokens: d.cacheCreationTokens,
      cacheReadTokens: d.cacheReadTokens,
      totalTokens: d.totalTokens,
      costUsd: Math.round(d.costUsd * 1e4) / 1e4,
      models: [...d.models],
    }));

  payload.daily = fullDaily.slice(-HISTORY_DAYS);

  const weekMap = new Map();
  for (const d of fullDaily) {
    const wk = isoWeek(d.date);
    const w = weekMap.get(wk) ?? { week: wk, totalTokens: 0, costUsd: 0, models: new Set() };
    w.totalTokens += d.totalTokens;
    w.costUsd += d.costUsd ?? 0;
    for (const m of d.models) w.models.add(m);
    weekMap.set(wk, w);
  }
  payload.weekly = [...weekMap.values()]
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((w) => ({
      week: w.week,
      totalTokens: w.totalTokens,
      costUsd: Math.round(w.costUsd * 1e4) / 1e4,
      models: [...w.models],
    }));

  payload.projects = [...projectBuckets.values()]
    .map((b) => ({
      project: b.project,
      path: b.path,
      known: b.known,
      sessions: b.sessions,
      totalTokens: b.totalTokens,
      inputTokens: b.inputTokens,
      outputTokens: b.outputTokens,
      costUsd: Number(b.costUsd.toFixed(4)),
      lastActivity: b.lastActivity,
      topSession: b.topSession,
      notePath: null,
      noteUri: null,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);

  // Assemble allTime from ledger (or current dayMap if ledger disabled)
  const effectiveDays = ledger?.days && Object.keys(ledger.days).length ? ledger.days : {};
  if (!Object.keys(effectiveDays).length) {
    for (const d of dailyForLedger) {
      effectiveDays[d.period] = {};
      for (const mb of d.modelBreakdowns) {
        effectiveDays[d.period][mb.modelName] = {
          input: mb.inputTokens,
          output: mb.outputTokens,
          cacheRead: mb.cacheReadTokens,
          cacheCreation: mb.cacheCreationTokens,
        };
      }
    }
  }

  const allDates = Object.keys(effectiveDays).sort();
  if (allDates.length > 0) {
    const modelMap = new Map();
    const cost = {
      currency: 'USD',
      rateCardDate: RATE_CARD_DATE,
      inputUsd: 0,
      outputUsd: 0,
      cacheReadUsd: 0,
      cacheWrite5mUsd: 0,
      cacheWrite1hUsd: 0,
      cacheSavingsUsd: 0,
      total5mUsd: 0,
      total1hUsd: 0,
      unpriced: new Set(),
    };
    for (const date of allDates) {
      for (const [model, c] of Object.entries(effectiveDays[date])) {
        const r = modelMap.get(model) ?? {
          model,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalTokens: 0,
          costUsd: 0,
        };
        r.inputTokens += c.input || 0;
        r.outputTokens += c.output || 0;
        r.cacheReadTokens += c.cacheRead || 0;
        r.cacheCreationTokens += c.cacheCreation || 0;
        r.totalTokens = r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheCreationTokens;
        const rate = geminiRateFor(model, date);
        if (!rate) {
          cost.unpriced.add(model);
        } else {
          const inp = ((c.input || 0) / 1e6) * rate.input;
          const out = ((c.output || 0) / 1e6) * rate.output;
          const rd = ((c.cacheRead || 0) / 1e6) * rate.cacheRead;
          const w5 = ((c.cacheCreation || 0) / 1e6) * rate.write5m;
          const w1 = ((c.cacheCreation || 0) / 1e6) * rate.write1h;
          r.costUsd += inp + out + rd + w5;
          cost.inputUsd += inp;
          cost.outputUsd += out;
          cost.cacheReadUsd += rd;
          cost.cacheWrite5mUsd += w5;
          cost.cacheWrite1hUsd += w1;
          // What the same reads would have cost as fresh input: the case for the cache.
          cost.cacheSavingsUsd += ((c.cacheRead || 0) / 1e6) * (rate.input - rate.cacheRead);
        }
        modelMap.set(model, r);
      }
    }
    // The write premium on estimated cache writes (see priceTokens), from the transcripts on disk.
    let premium5m = 0;
    for (const [model, p] of writePremium) {
      const r = modelMap.get(model);
      if (!r || cost.unpriced.has(model)) continue;
      r.costUsd += p.m5;
      premium5m += p.m5;
      cost.cacheWrite5mUsd += p.m5;
      cost.cacheWrite1hUsd += p.h1;
    }
    const micro = (v) => Math.round(v * 1e6) / 1e6;
    const models = [...modelMap.values()]
      .map((m) => ({
        ...m,
        costUsd: cost.unpriced.has(m.model) ? null : micro(m.costUsd),
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);
    const totals = models.reduce(
      (acc, m) => ({
        inputTokens: acc.inputTokens + m.inputTokens,
        outputTokens: acc.outputTokens + m.outputTokens,
        cacheReadTokens: acc.cacheReadTokens + m.cacheReadTokens,
        cacheCreationTokens: acc.cacheCreationTokens + m.cacheCreationTokens,
        totalTokens: acc.totalTokens + m.totalTokens,
      }),
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0 },
    );

    payload.allTime = {
      source: 'gemini-usage-ledger',
      firstSessionDate: allDates[0],
      computedAt: new Date().toISOString(),
      baseline: null,
      extended: {
        days: allDates.length,
        from: allDates[0],
        through: allDates[allDates.length - 1],
        source: 'Antigravity brain transcripts, persisted in .psyche/gemini-usage-ledger.json',
      },
      coveredThrough: allDates[allDates.length - 1],
      totalSessions: conversations.length,
      totalMessages,
      models,
      totals,
      // "How much went INTO the cache", which no record states. Gemini 4 bills no write
      // (implicit caching only); the dollars are Claude's write premium on its share.
      estimatedCacheWrites: {
        tokens: cacheWriteEst,
        costUsd: micro(premium5m),
        method: 'growth of the cached prefix between consecutive calls, over the transcripts on disk',
      },
      cost: {
        currency: 'USD',
        rateCardDate: RATE_CARD_DATE,
        inputUsd: micro(cost.inputUsd),
        outputUsd: micro(cost.outputUsd),
        cacheReadUsd: micro(cost.cacheReadUsd),
        cacheWrite5mUsd: micro(cost.cacheWrite5mUsd),
        cacheWrite1hUsd: micro(cost.cacheWrite1hUsd),
        cacheSavingsUsd: micro(cost.cacheSavingsUsd),
        total5mUsd: micro(cost.inputUsd + cost.outputUsd + cost.cacheReadUsd + cost.cacheWrite5mUsd),
        total1hUsd: micro(cost.inputUsd + cost.outputUsd + cost.cacheReadUsd + cost.cacheWrite1hUsd),
        unpriced: [...cost.unpriced],
      },
    };
  }

  // Active 5-hour burn block
  if (activeBlockTurns.length > 0) {
    activeBlockTurns.sort((a, b) => a.atMs - b.atMs);
    const startMs = activeBlockTurns[0].atMs;
    const endMs = startMs + 5 * 3600_000;
    const elapsedMin = Math.max(1, (Date.now() - startMs) / 60_000);
    const blockTokens = activeBlockTurns.reduce((n, t) => n + t.totalTokens, 0);
    const blockCost = activeBlockTurns.reduce((n, t) => n + t.costUsd, 0);
    const tpm = Math.round(blockTokens / elapsedMin);
    const cph = Math.round((blockCost / (elapsedMin / 60)) * 100) / 100;
    const remMin = Math.max(0, Math.round((endMs - Date.now()) / 60_000));
    payload.burn.tokensPerMinute = tpm;
    payload.burn.costPerHour = cph;
    payload.burn.source = 'agy brain 5h window';
    payload.burn.block = {
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      totalTokens: blockTokens,
      costUsd: Math.round(blockCost * 1e4) / 1e4,
      entries: activeBlockTurns.length,
      models: [...new Set(activeBlockTurns.map((t) => t.model))],
      tokensPerMinute: tpm,
      costPerHour: cph,
      projectedTokens: Math.round(blockTokens + tpm * remMin),
      projectedCostUsd: Math.round((blockCost + cph * (remMin / 60)) * 100) / 100,
      remainingMinutes: remMin,
      estimated: true,
      source: 'agy brain 5h window',
    };
  }

  const totalTok = fullDaily.reduce((n, d) => n + d.totalTokens, 0);
  const totalCost = fullDaily.reduce((n, d) => n + (d.costUsd ?? 0), 0);
  payload.totals = {
    totalTokens: totalTok,
    costUsd: Math.round(totalCost * 1e4) / 1e4,
    days: fullDaily.length,
    sessions: conversations.length,
    unattributedSessions: unattributed,
    since: fullDaily[0]?.date ?? null,
    chartDays: Math.min(HISTORY_DAYS, payload.daily.length),
  };

  payload.tools = [
    {
      name: 'agy-brain-reader',
      call: 'brain/*/.system_generated/logs/transcript.jsonl + conversation_summaries.db',
      available: conversations.length > 0 || brainDirs.some((d) => existsSync(d)),
      via: 'direct',
      argv: null,
      ms: Date.now() - startedAt,
      error: null,
    },
  ];

  // Honesty ledger: quota windows stay null (absent, NOT in estimates[]);
  // cost and burn figures ARE estimates from the provisional rate card.
  const estimates = [];
  if (payload.burn.tokensPerMinute !== null) estimates.push('burn.tokensPerMinute');
  if (payload.burn.costPerHour !== null) estimates.push('burn.costPerHour');
  if (payload.burn.block) estimates.push('burn.block');
  if (payload.daily.length) estimates.push('daily[].costUsd');
  if (payload.projects.length) estimates.push('projects[].costUsd');
  if (payload.allTime?.cost) estimates.push('allTime.cost');
  if (payload.allTime?.estimatedCacheWrites) estimates.push('allTime.estimatedCacheWrites');
  payload.estimates = estimates;

  payload.ready = true;
  payload.generatedAt = new Date().toISOString();
  payload.ms = Date.now() - startedAt;
  return payload;
}
