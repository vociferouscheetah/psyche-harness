/**
 * providers/grok.js — Grok CLI (`grok`) meter provider for /api/tokens.
 *
 * Per the Grok CLI's own `~/.grok/docs/user-guide/17-sessions.md`:
 * - Walks `~/.grok/sessions/<encoded-cwd>/<session-id>/` (override via
 *   `PSYCHE_GROK_SESSIONS_DIR`; `'none'` disables for hermetic tests).
 * - Reads `summary.json`, `usage.json`, and `signals.json` in each session directory.
 * - Converts `costUsdTicks` ($10^{10}$ ticks per USD per 17-sessions.md line 288) into
 *   vendor-reported actual dollars.
 * - Because Grok reports actual billed cost in `usage.json`, `daily[].costUsd` and
 *   `projects[].costUsd` are measurements and are NOT added to `estimates[]`.
 */

import { readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../../config.js';
import { grokSessionsRoot, readCachedJson } from '../../adapters/grok.js';
import { matchConfiguredProject } from '../../adapters/agy.js';
import { emptyPayload, isoWeek, num } from './claude.js';

const HISTORY_DAYS = Number(process.env.PSYCHE_TOKENS_DAYS ?? 30);
const TICKS_PER_USD = 1e10;

function ticksToUsd(ticks, directUsd) {
  if (typeof directUsd === 'number' && Number.isFinite(directUsd)) return directUsd;
  if (typeof ticks === 'number' && Number.isFinite(ticks)) return ticks / TICKS_PER_USD;
  return 0;
}

export async function collectGrok() {
  const startedAt = Date.now();
  const payload = emptyPayload('grok');
  payload.quota.plan = 'xAI Grok CLI';
  payload.quota.tier = 'usage-billed (costUsdTicks)';
  payload.quota.capture.install.why = 'Grok persists per-turn usage and costUsdTicks in ~/.grok/sessions/*/*/usage.json';
  payload.effort = {
    title: 'Reasoning effort on Grok',
    levels: ['low', 'medium', 'high', 'xhigh'],
    body:
      'Grok records reasoningTokens and costUsdTicks (1e10 ticks per USD) on every turn in usage.json. ' +
      'Costs shown on this tab are vendor-reported actuals rather than list-price estimates.',
    flag: 'grok --model grok-4.7',
  };

  const override = process.env.PSYCHE_GROK_SESSIONS_DIR;
  if (override && override.trim().toLowerCase() === 'none') {
    payload.tools = [
      {
        name: 'grok-usage-reader',
        call: '~/.grok/sessions/*/*/usage.json',
        available: false,
        via: 'disabled',
        argv: null,
        ms: 0,
        error: 'PSYCHE_GROK_SESSIONS_DIR=none',
      },
    ];
    payload.generatedAt = new Date().toISOString();
    payload.ms = Date.now() - startedAt;
    return payload;
  }

  const root = grokSessionsRoot();
  let cwdDirs = [];
  try {
    cwdDirs = await readdir(root, { withFileTypes: true });
  } catch {
    cwdDirs = [];
  }

  const dayMap = new Map();
  const projectBuckets = new Map();
  const modelTotals = new Map();
  let sessionCount = 0;
  let unattributed = 0;
  let totalMessages = 0;
  let firstDate = null;
  let lastDate = null;

  for (const d1 of cwdDirs) {
    if (!d1.isDirectory()) continue;
    const p1 = join(root, d1.name);
    let sessDirs = [];
    try {
      sessDirs = await readdir(p1, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d2 of sessDirs) {
      if (!d2.isDirectory()) continue;
      const sDir = join(p1, d2.name);
      const usagePath = join(sDir, 'usage.json');
      const summaryPath = join(sDir, 'summary.json');
      const usage = await readCachedJson(usagePath);
      const summary = await readCachedJson(summaryPath);
      if (!usage && !summary) continue;
      if (!usage?.session && !Array.isArray(usage?.turns)) continue;

      sessionCount += 1;
      totalMessages += Number(summary?.num_chat_messages ?? usage?.session?.turnCount ?? 0) || 0;

      const rawCwd = String(summary?.info?.cwd || summary?.git_root_dir || '').replace(/\\/g, '/');
      const matched = matchConfiguredProject(rawCwd);
      const cfgHit = (config.projects || []).find((p) => p.name === matched.project);
      const projName = cfgHit ? cfgHit.name : matched.project || '(unattributed)';
      const projPath = cfgHit ? cfgHit.path : matched.cwd || '';
      const projKnown = Boolean(cfgHit);
      if (projName === '(unattributed)') unattributed += 1;

      let pBucket = projectBuckets.get(projName);
      if (!pBucket) {
        pBucket = {
          project: projName,
          path: projPath,
          known: projKnown,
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
        projectBuckets.set(projName, pBucket);
      }
      pBucket.sessions += 1;
      const lastAct = summary?.last_active_at || summary?.updated_at || usage?.updatedAt || null;
      if (lastAct && (!pBucket.lastActivity || lastAct > pBucket.lastActivity)) {
        pBucket.lastActivity = lastAct;
      }

      const sTot = usage.session ?? {};
      const sessCost = ticksToUsd(sTot.costUsdTicks, sTot.costUsd ?? sTot.total_cost_usd);
      const sessInput = num(sTot.inputTokens) ?? 0;
      const sessOutput = num(sTot.outputTokens) ?? 0;
      const sessTotal = num(sTot.totalTokens) ?? sessInput + sessOutput;
      pBucket.totalTokens += sessTotal;
      pBucket.inputTokens += sessInput;
      pBucket.outputTokens += sessOutput;
      pBucket.costUsd += sessCost;
      if (sessCost > pBucket.topSessionCost) {
        pBucket.topSessionCost = sessCost;
        pBucket.topSession = usage.sessionId || summary?.info?.id || d2.name;
      }

      const turns =
        Array.isArray(usage.turns) && usage.turns.length > 0
          ? usage.turns
          : [
              {
                endedAt: usage.updatedAt || summary?.updated_at || new Date().toISOString(),
                ...sTot,
              },
            ];

      for (const turn of turns) {
        const date = String(turn.endedAt || usage.updatedAt || summary?.updated_at || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        if (!firstDate || date < firstDate) firstDate = date;
        if (!lastDate || date > lastDate) lastDate = date;

        const model = String(turn.primaryModelId || sTot.primaryModelId || summary?.current_model_id || 'grok-4.7');
        const inputTokens = num(turn.inputTokens) ?? 0;
        const outputTokens = num(turn.outputTokens) ?? 0;
        const cacheReadTokens = num(turn.cachedReadTokens ?? turn.cacheReadTokens) ?? 0;
        const cacheCreationTokens = num(turn.cacheCreationTokens) ?? 0;
        const totalTokens = num(turn.totalTokens) ?? inputTokens + outputTokens;
        const costUsd = ticksToUsd(turn.costUsdTicks, turn.costUsd ?? turn.total_cost_usd);

        let dEntry = dayMap.get(date);
        if (!dEntry) {
          dEntry = {
            date,
            inputTokens: 0,
            outputTokens: 0,
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            models: new Set(),
          };
          dayMap.set(date, dEntry);
        }
        dEntry.inputTokens += inputTokens;
        dEntry.outputTokens += outputTokens;
        dEntry.cacheCreationTokens += cacheCreationTokens;
        dEntry.cacheReadTokens += cacheReadTokens;
        dEntry.totalTokens += totalTokens;
        dEntry.costUsd += costUsd;
        dEntry.models.add(model);

        let mRow = modelTotals.get(model);
        if (!mRow) {
          mRow = {
            model,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            totalTokens: 0,
            costUsd: 0,
          };
          modelTotals.set(model, mRow);
        }
        mRow.inputTokens += inputTokens;
        mRow.outputTokens += outputTokens;
        mRow.cacheReadTokens += cacheReadTokens;
        mRow.cacheCreationTokens += cacheCreationTokens;
        mRow.totalTokens += totalTokens;
        mRow.costUsd += costUsd;
      }
    }
  }

  const fullDaily = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      cacheCreationTokens: d.cacheCreationTokens,
      cacheReadTokens: d.cacheReadTokens,
      totalTokens: d.totalTokens,
      costUsd: Math.round(d.costUsd * 1e6) / 1e6,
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
      costUsd: Math.round(w.costUsd * 1e6) / 1e6,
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

  const totalTokens = fullDaily.reduce((n, d) => n + d.totalTokens, 0);
  const totalCost = Math.round(fullDaily.reduce((n, d) => n + (d.costUsd ?? 0), 0) * 1e6) / 1e6;

  payload.totals = {
    totalTokens,
    costUsd: totalCost,
    days: fullDaily.length,
    sessions: sessionCount,
    unattributedSessions: unattributed,
    since: firstDate,
    chartDays: Math.min(HISTORY_DAYS, payload.daily.length),
  };

  if (modelTotals.size > 0) {
    const models = [...modelTotals.values()]
      .map((m) => ({ ...m, costUsd: Math.round(m.costUsd * 1e6) / 1e6 }))
      .sort((a, b) => b.totalTokens - a.totalTokens);
    const sums = models.reduce(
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
      source: 'grok sessions usage.json',
      firstSessionDate: firstDate,
      computedAt: new Date().toISOString(),
      baseline: { source: 'usage.json', through: lastDate },
      extended: null,
      coveredThrough: lastDate,
      totalSessions: sessionCount,
      totalMessages,
      models,
      totals: sums,
      cost: {
        currency: 'USD',
        rateCardDate: 'vendor-billed (costUsdTicks / 1e10)',
        inputUsd: totalCost,
        outputUsd: 0,
        cacheReadUsd: 0,
        cacheWrite5mUsd: 0,
        cacheWrite1hUsd: 0,
        total5mUsd: totalCost,
        total1hUsd: totalCost,
        unpriced: [],
      },
    };
  }

  payload.tools = [
    {
      name: 'grok-usage-reader',
      call: '~/.grok/sessions/*/*/usage.json',
      available: sessionCount > 0 || existsSync(root),
      via: 'direct',
      argv: null,
      ms: Date.now() - startedAt,
      error: null,
    },
  ];

  // Grok's costs are vendor-reported actuals in usage.json, NOT estimates!
  payload.estimates = [];
  payload.ready = true;
  payload.generatedAt = new Date().toISOString();
  payload.ms = Date.now() - startedAt;
  return payload;
}
