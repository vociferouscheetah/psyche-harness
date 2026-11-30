/**
 * GET /api/tokens — the multi-harness quota & token instrument.
 *
 * Delegates to the three meter providers:
 *   - `providers/claude.js` — OAuth usage meter + stats-cache + usage-ledger + ccusage + claude-monitor
 *   - `providers/gemini.js` — Antigravity (`agy`) compact brain transcripts + conversation_summaries.db + gemini-usage-ledger
 *   - `providers/grok.js`   — Grok CLI (`grok`) session usage.json (`costUsdTicks / 1e10`) + summary.json
 *
 * The top level is the requested provider's payload (`?provider=claude|gemini|grok`,
 * default claude), with `providers: { claude, gemini, grok }` attached alongside so the
 * UI switcher can flip between providers without a second round-trip.
 */

import {
  METER_RACE_MS,
  collectClaude,
  emptyPayload,
  getLastMeterResult,
  overlayMeter,
  readMeter,
} from './providers/claude.js';
import { collectGemini } from './providers/gemini.js';
import { collectGrok } from './providers/grok.js';

const CACHE_TTL_MS = Number(process.env.PSYCHE_TOKENS_TTL_MS ?? 90_000);
const DEFAULT_WAIT_MS = 30_000;
const LIVE_DAILY = 14;

let cache = { at: 0, bundle: null };
let inflight = null;

async function collectAll() {
  const [claude, gemini, grok] = await Promise.all([
    collectClaude().catch((err) => {
      const p = emptyPayload('claude');
      p.warnings.push(`claude token collection failed: ${String(err?.message || err)}`);
      p.generatedAt = new Date().toISOString();
      return p;
    }),
    collectGemini().catch((err) => {
      const p = emptyPayload('gemini');
      p.warnings.push(`gemini token collection failed: ${String(err?.message || err)}`);
      p.generatedAt = new Date().toISOString();
      return p;
    }),
    collectGrok().catch((err) => {
      const p = emptyPayload('grok');
      p.warnings.push(`grok token collection failed: ${String(err?.message || err)}`);
      p.generatedAt = new Date().toISOString();
      return p;
    }),
  ]);
  return { claude, gemini, grok };
}

function refresh() {
  if (!inflight) {
    inflight = collectAll()
      .then((bundle) => {
        cache = { at: Date.now(), bundle };
        return bundle;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

function liveDelta(payload, meta) {
  return {
    ok: true,
    live: true,
    provider: payload.provider ?? 'claude',
    ready: payload.ready,
    generatedAt: payload.generatedAt,
    quota: {
      plan: payload.quota.plan,
      tier: payload.quota.tier,
      official: payload.quota.official,
      meterAt: payload.quota.meterAt ?? null,
      fiveHour: payload.quota.fiveHour,
      sevenDay: payload.quota.sevenDay,
      limits: payload.quota.limits,
    },
    burn: payload.burn,
    daily: payload.daily.slice(-LIVE_DAILY),
    totals: payload.totals,
    estimates: payload.estimates,
    warnings: payload.warnings,
    ...meta,
  };
}

function selectProvider(req) {
  const p = String(req.query?.provider ?? 'claude').toLowerCase();
  if (p === 'gemini' || p === 'agy') return 'gemini';
  if (p === 'grok') return 'grok';
  return 'claude';
}

function shapeResponse(bundle, providerKey, extra) {
  const claudeLive = overlayMeter(bundle.claude, getLastMeterResult());
  const providers = {
    claude: claudeLive,
    gemini: bundle.gemini,
    grok: bundle.grok,
  };
  const primary = providers[providerKey] ?? claudeLive;
  return {
    ...primary,
    provider: providerKey,
    providers,
    ...extra,
  };
}

export async function getTokens(req, res) {
  const wait = Math.max(0, Math.min(120_000, Number(req.query.wait ?? DEFAULT_WAIT_MS) || 0));
  const force = req.query.refresh === '1' || req.query.refresh === 'true';
  const providerKey = selectProvider(req);
  const now = Date.now();

  /* -- ?live=1 — answer from cache, refresh behind the response ------------- */
  if (req.query.live === '1' || req.query.live === 'true') {
    if (cache.bundle) {
      const ageMs = now - cache.at;
      const stale = ageMs >= CACHE_TTL_MS;
      if (stale && !inflight) void refresh().catch(() => {});
      if (providerKey === 'claude') {
        const fresh = await Promise.race([
          readMeter().catch(() => getLastMeterResult()),
          new Promise((r) => setTimeout(() => r(getLastMeterResult()), METER_RACE_MS)),
        ]);
        res.json(
          liveDelta(overlayMeter(cache.bundle.claude, fresh), {
            cached: true,
            stale,
            refreshing: stale,
            ageMs,
          }),
        );
        return;
      }
      const target = cache.bundle[providerKey] ?? cache.bundle.claude;
      res.json(liveDelta(target, { cached: true, stale, refreshing: stale, ageMs }));
      return;
    }
    if (!inflight) void refresh().catch(() => {});
    res.json(liveDelta(emptyPayload(providerKey), { cached: false, stale: false, refreshing: true, ageMs: null }));
    return;
  }

  if (!force && cache.bundle && now - cache.at < CACHE_TTL_MS) {
    res.json(shapeResponse(cache.bundle, providerKey, { cached: true, ageMs: now - cache.at }));
    return;
  }

  /* Fast-path non-Claude providers when the full bundle is cold or forced:
     Gemini (~10-120ms) and Grok (~1-7ms) read local files and SQLite directly
     and must not block on Claude's 3-second ccusage subprocess shellout. */
  if (providerKey === 'gemini' || providerKey === 'grok') {
    if (!inflight) void refresh().catch(() => {});
    const collector = providerKey === 'gemini' ? collectGemini : collectGrok;
    const direct = await collector().catch((err) => {
      const p = emptyPayload(providerKey);
      p.warnings.push(`${providerKey} token collection failed: ${String(err?.message || err)}`);
      p.generatedAt = new Date().toISOString();
      return p;
    });
    const baseBundle = cache.bundle
      ? { ...cache.bundle, [providerKey]: direct }
      : {
          claude: emptyPayload('claude'),
          gemini: providerKey === 'gemini' ? direct : emptyPayload('gemini'),
          grok: providerKey === 'grok' ? direct : emptyPayload('grok'),
        };
    if (cache.bundle) cache.bundle[providerKey] = direct;
    res.json(shapeResponse(baseBundle, providerKey, { cached: false, ageMs: 0 }));
    return;
  }

  const pending = refresh();
  const fresh = await Promise.race([pending, new Promise((r) => setTimeout(() => r(null), wait))]);

  if (fresh) {
    res.json(shapeResponse(fresh, providerKey, { cached: false, ageMs: 0 }));
    return;
  }
  if (cache.bundle) {
    res.json(
      shapeResponse(cache.bundle, providerKey, {
        cached: true,
        stale: true,
        refreshing: true,
        ageMs: Date.now() - cache.at,
      }),
    );
    return;
  }

  const warming = emptyPayload(providerKey);
  warming.refreshing = true;
  warming.warnings.push(`still reading the tools — waited ${wait}ms. Ask again; the refresh keeps running.`);
  res.json({
    ...warming,
    providers: {
      claude: emptyPayload('claude'),
      gemini: emptyPayload('gemini'),
      grok: emptyPayload('grok'),
    },
    cached: false,
    ageMs: null,
  });
}
