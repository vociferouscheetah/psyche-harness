/**
 * providers/claude.js — Claude Code meter provider for /api/tokens. Its sources:
 *   1. GET oauth/usage (official 5h/7d/scoped meter)
 *   2. ~/.claude/stats-cache.json (all-time baseline)
 *   3. .psyche/usage-ledger.json (monotonic per-day, per-model extension)
 *   4. ccusage daily/weekly/session + blocks --active
 *   5. claude-monitor fallback when oauth/usage does not answer
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { config, repoRoot } from '../../config.js';
import { which, spawnSpec, run } from '../../exec.js';
import { obsidianUri } from '../../vault.js';

const CCUSAGE_SPEC = process.env.PSYCHE_CCUSAGE_SPEC ?? 'ccusage@latest';
const HISTORY_DAYS = Number(process.env.PSYCHE_TOKENS_DAYS ?? 30);
const TOOL_TIMEOUT_MS = Number(process.env.PSYCHE_TOKENS_TIMEOUT_MS ?? 60_000);

export const CAPTURE_PATH = join(homedir(), '.claude-monitor', 'statusline', 'latest.json');

export const CAPTURE_INSTALL = {
  file: '~/.claude/settings.json',
  settings: { statusLine: { type: 'command', command: 'uvx claude-monitor --statusline' } },
  why: 'a fallback for machines where the oauth meter cannot answer',
};

const OAUTH_USAGE_URL = process.env.PSYCHE_OAUTH_USAGE ?? 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_TIMEOUT_MS = Number(process.env.PSYCHE_OAUTH_TIMEOUT_MS ?? 8000);
const CREDENTIALS_PATH = process.env.PSYCHE_CREDENTIALS_PATH ?? join(homedir(), '.claude', '.credentials.json');
const STATS_CACHE_PATH = process.env.PSYCHE_STATS_CACHE ?? join(homedir(), '.claude', 'stats-cache.json');
const LEDGER_PATH = process.env.PSYCHE_USAGE_LEDGER ?? join(repoRoot, '.psyche', 'usage-ledger.json');

export const METER_TTL_MS = Number(process.env.PSYCHE_METER_TTL_MS ?? 20_000);
export const METER_RACE_MS = 3000;
const METER_SAMPLES = 400;

const RATE_CARD_DATE = '2026-08-04';
const RATE_CARD = {
  'claude-fable-5': { input: 10, output: 50 },
  'claude-mythos-5': { input: 10, output: 50 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-opus-4-5': { input: 5, output: 25 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-sonnet-4-5': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

export function rateFor(model) {
  if (RATE_CARD[model]) return RATE_CARD[model];
  const family = Object.keys(RATE_CARD)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return family ? RATE_CARD[family] : null;
}

function resolveTool(envKey, name, fallbacks) {
  const override = process.env[envKey];
  if (override) {
    if (override.trim().toLowerCase() === 'none') {
      return { name, available: false, argv: null, via: 'disabled', reason: `${envKey}=none` };
    }
    try {
      const argv = JSON.parse(override);
      if (Array.isArray(argv) && argv.length && argv.every((a) => typeof a === 'string')) {
        return { name, available: true, argv, via: `${envKey}` };
      }
    } catch {
      /* fall through */
    }
    return { name, available: false, argv: null, via: 'disabled', reason: `${envKey} was not a JSON string array` };
  }

  const direct = which(name);
  if (direct) return { name, available: true, argv: [direct], via: 'PATH' };

  for (const fb of fallbacks) {
    const exe = which(fb.exe);
    if (exe) return { name, available: true, argv: [exe, ...fb.args], via: fb.via };
  }

  return {
    name,
    available: false,
    argv: null,
    via: 'missing',
    reason: `${name} is not on PATH and no runner (${fallbacks.map((f) => f.exe).join(', ')}) was found`,
  };
}

const ccusageTool = () =>
  resolveTool('PSYCHE_CCUSAGE_CMD', 'ccusage', [
    { exe: 'pnpm', args: ['dlx', CCUSAGE_SPEC], via: `pnpm dlx ${CCUSAGE_SPEC}` },
  ]);

const monitorTool = () =>
  resolveTool('PSYCHE_CLAUDE_MONITOR_CMD', 'claude-monitor', [
    { exe: 'uvx', args: ['claude-monitor'], via: 'uvx claude-monitor' },
  ]);

async function runJson(tool, args) {
  const started = Date.now();
  const report = { name: tool.name, available: tool.available, via: tool.via, argv: null, ms: 0, error: tool.reason ?? null };
  if (!tool.available) return { report, data: null };

  const argv = [...tool.argv, ...args];
  report.argv = argv;
  const spec = spawnSpec(argv[0], argv.slice(1));
  const result = await run(spec.file, spec.args, { timeout: TOOL_TIMEOUT_MS });
  report.ms = Date.now() - started;

  if (result.error) {
    report.available = false;
    report.error = result.error;
    return { report, data: null };
  }
  if (result.timedOut) {
    report.error = `timed out after ${TOOL_TIMEOUT_MS}ms`;
    return { report, data: null };
  }
  if (result.code !== 0) {
    report.error = `exit ${result.code}${result.stderr ? ` — ${result.stderr.trim().slice(0, 200)}` : ''}`;
    return { report, data: null };
  }

  const start = result.stdout.indexOf('{');
  const end = result.stdout.lastIndexOf('}');
  if (start < 0 || end <= start) {
    report.error = 'no JSON object in output';
    return { report, data: null };
  }
  try {
    return { report, data: JSON.parse(result.stdout.slice(start, end + 1)) };
  } catch (err) {
    report.error = `output was not valid JSON — ${String(err?.message || err).slice(0, 120)}`;
    return { report, data: null };
  }
}

async function readCredentials() {
  try {
    const raw = JSON.parse(await readFile(CREDENTIALS_PATH, 'utf8'));
    const oauth = raw?.claudeAiOauth;
    if (!oauth?.accessToken) {
      return { ok: false, reason: 'no claudeAiOauth.accessToken in the credentials file (API-key login?)' };
    }
    return {
      ok: true,
      token: oauth.accessToken,
      subscriptionType: typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType : null,
      rateLimitTier: typeof oauth.rateLimitTier === 'string' ? oauth.rateLimitTier : null,
    };
  } catch (err) {
    return { ok: false, reason: `credentials unreadable — ${String(err?.message || err).slice(0, 120)}` };
  }
}

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function oauthWindow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pct = num(raw.utilization);
  if (pct === null) return null;
  const resetsAt = typeof raw.resets_at === 'string' ? raw.resets_at : null;
  const epoch = resetsAt ? Date.parse(resetsAt) / 1000 : NaN;
  return {
    usedPercentage: pct,
    tokensUsed: null,
    tokenLimit: null,
    resetsAt,
    resetsAtEpoch: Number.isFinite(epoch) ? Math.round(epoch) : null,
    confidence: 'official',
    source: 'oauth',
    estimated: false,
  };
}

function oauthLimits(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const l of rows) {
    if (!l || typeof l !== 'object') continue;
    const pct = num(l.percent);
    if (pct === null) continue;
    const kind = typeof l.kind === 'string' ? l.kind : 'unknown';
    const model = typeof l.scope?.model?.display_name === 'string' ? l.scope.model.display_name : null;
    const label =
      kind === 'session'
        ? 'current session · 5h'
        : kind === 'weekly_all'
          ? 'week · all models'
          : kind === 'weekly_scoped'
            ? `week · ${model ?? 'scoped'}`
            : kind.replace(/_/g, ' ');
    const resetsAt = typeof l.resets_at === 'string' ? l.resets_at : null;
    const epoch = resetsAt ? Date.parse(resetsAt) / 1000 : NaN;
    out.push({
      kind,
      label,
      model,
      percent: pct,
      severity: typeof l.severity === 'string' ? l.severity : 'normal',
      resetsAt,
      resetsAtEpoch: Number.isFinite(epoch) ? Math.round(epoch) : null,
      active: l.is_active === true,
    });
  }
  return out;
}

async function fetchOauthUsage() {
  const started = Date.now();
  const report = { name: 'oauth-usage', available: false, via: 'oauth', argv: null, ms: 0, error: null };
  if (OAUTH_USAGE_URL.trim().toLowerCase() === 'off') {
    report.via = 'disabled';
    report.error = 'PSYCHE_OAUTH_USAGE=off';
    return { report, data: null, creds: null };
  }
  const creds = await readCredentials();
  if (!creds.ok) {
    report.error = creds.reason;
    return { report, data: null, creds: null };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_TIMEOUT_MS);
  try {
    const res = await fetch(OAUTH_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    report.ms = Date.now() - started;
    if (res.status === 401 || res.status === 403) {
      report.error = `HTTP ${res.status} — the access token has expired; any Claude Code turn refreshes it`;
      return { report, data: null, creds };
    }
    if (!res.ok) {
      report.error = `HTTP ${res.status}`;
      return { report, data: null, creds };
    }
    const data = await res.json();
    report.available = true;
    return { report, data, creds };
  } catch (err) {
    report.ms = Date.now() - started;
    report.error = controller.signal.aborted
      ? `timed out after ${OAUTH_TIMEOUT_MS}ms`
      : `unreachable — ${String(err?.message || err).slice(0, 120)}`;
    return { report, data: null, creds };
  } finally {
    clearTimeout(timer);
  }
}

async function readStatsCache() {
  if (STATS_CACHE_PATH.trim().toLowerCase() === 'none') return null;
  let raw;
  try {
    raw = JSON.parse(await readFile(STATS_CACHE_PATH, 'utf8'));
  } catch {
    return null;
  }
  const usage = raw?.modelUsage;
  if (!usage || typeof usage !== 'object') return null;

  const models = [];
  for (const [model, m] of Object.entries(usage)) {
    if (!m || typeof m !== 'object') continue;
    models.push({
      model,
      inputTokens: num(m.inputTokens) ?? 0,
      outputTokens: num(m.outputTokens) ?? 0,
      cacheReadTokens: num(m.cacheReadInputTokens) ?? 0,
      cacheCreationTokens: num(m.cacheCreationInputTokens) ?? 0,
    });
  }
  return {
    firstSessionDate: typeof raw.firstSessionDate === 'string' ? raw.firstSessionDate : null,
    computedAt: typeof raw.lastComputedDate === 'string' ? raw.lastComputedDate : null,
    totalSessions: num(raw.totalSessions),
    totalMessages: num(raw.totalMessages),
    models,
  };
}

/** A provider's per-day usage ledger at `path`; `'none'` disables it (read gives null, write does nothing). */
export async function readLedger(path) {
  if (path.trim().toLowerCase() === 'none') return null;
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    return raw && typeof raw.days === 'object' ? raw : { days: {} };
  } catch {
    return { days: {} };
  }
}

export function upsertLedger(ledger, dailyRows) {
  if (!ledger || !Array.isArray(dailyRows)) return false;
  let changed = false;
  for (const row of dailyRows) {
    const date = String(row?.period ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(row.modelBreakdowns)) continue;
    const day = (ledger.days[date] ??= {});
    for (const mb of row.modelBreakdowns) {
      const model = typeof mb?.modelName === 'string' ? mb.modelName : null;
      if (!model) continue;
      const cur = (day[model] ??= { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
      for (const [k, v] of [
        ['input', num(mb.inputTokens)],
        ['output', num(mb.outputTokens)],
        ['cacheRead', num(mb.cacheReadTokens)],
        ['cacheCreation', num(mb.cacheCreationTokens)],
      ]) {
        if (v !== null && v > cur[k]) {
          cur[k] = v;
          changed = true;
        }
      }
    }
  }
  return changed;
}

export async function writeLedger(path, ledger) {
  if (!ledger || path.trim().toLowerCase() === 'none') return;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ ...ledger, updatedAt: new Date().toISOString() }, null, 1));
  } catch {
    /* ignore */
  }
}

/** `'YYYY-MM-DD'` -> its ISO-8601 week, `'YYYY-Www'`. */
export function isoWeek(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function assembleAllTime(stats, ledger) {
  if (!stats && !(ledger && Object.keys(ledger.days ?? {}).length)) return null;
  const rows = new Map();
  const add = (model, c) => {
    const r = rows.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
    r.inputTokens += c.inputTokens;
    r.outputTokens += c.outputTokens;
    r.cacheReadTokens += c.cacheReadTokens;
    r.cacheCreationTokens += c.cacheCreationTokens;
    rows.set(model, r);
  };
  for (const m of stats?.models ?? []) add(m.model, m);

  let extended = null;
  if (ledger?.days) {
    const after = stats?.computedAt ?? '';
    const dates = Object.keys(ledger.days).filter((d) => d > after).sort();
    for (const d of dates) {
      for (const [model, c] of Object.entries(ledger.days[d])) {
        add(model, {
          inputTokens: c.input,
          outputTokens: c.output,
          cacheReadTokens: c.cacheRead,
          cacheCreationTokens: c.cacheCreation,
        });
      }
    }
    if (dates.length) {
      extended = {
        days: dates.length,
        from: dates[0],
        through: dates[dates.length - 1],
        source: 'ccusage daily, persisted in .psyche/usage-ledger.json',
      };
    }
  }

  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0 };
  const models = [...rows.values()].map((row) => {
    row.totalTokens = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheCreationTokens;
    totals.inputTokens += row.inputTokens;
    totals.outputTokens += row.outputTokens;
    totals.cacheReadTokens += row.cacheReadTokens;
    totals.cacheCreationTokens += row.cacheCreationTokens;
    totals.totalTokens += row.totalTokens;
    return row;
  });
  models.sort((a, b) => b.totalTokens - a.totalTokens);

  const micro = (v) => Math.round(v * 1e6) / 1e6;
  const cost = {
    currency: 'USD',
    rateCardDate: RATE_CARD_DATE,
    inputUsd: 0,
    outputUsd: 0,
    cacheReadUsd: 0,
    cacheWrite5mUsd: 0,
    cacheWrite1hUsd: 0,
    total5mUsd: 0,
    total1hUsd: 0,
    unpriced: [],
  };
  for (const row of models) {
    const rate = rateFor(row.model);
    if (!rate) {
      row.costUsd = null;
      cost.unpriced.push(row.model);
      continue;
    }
    const input = (row.inputTokens / 1e6) * rate.input;
    const output = (row.outputTokens / 1e6) * rate.output;
    const read = (row.cacheReadTokens / 1e6) * rate.input * 0.1;
    const write5m = (row.cacheCreationTokens / 1e6) * rate.input * 1.25;
    const write1h = (row.cacheCreationTokens / 1e6) * rate.input * 2;
    row.costUsd = micro(input + output + read + write5m);
    cost.inputUsd += input;
    cost.outputUsd += output;
    cost.cacheReadUsd += read;
    cost.cacheWrite5mUsd += write5m;
    cost.cacheWrite1hUsd += write1h;
  }
  cost.total5mUsd = micro(cost.inputUsd + cost.outputUsd + cost.cacheReadUsd + cost.cacheWrite5mUsd);
  cost.total1hUsd = micro(cost.inputUsd + cost.outputUsd + cost.cacheReadUsd + cost.cacheWrite1hUsd);
  cost.inputUsd = micro(cost.inputUsd);
  cost.outputUsd = micro(cost.outputUsd);
  cost.cacheReadUsd = micro(cost.cacheReadUsd);
  cost.cacheWrite5mUsd = micro(cost.cacheWrite5mUsd);
  cost.cacheWrite1hUsd = micro(cost.cacheWrite1hUsd);

  return {
    source: stats && extended ? 'stats-cache + ledger' : stats ? 'stats-cache' : 'ledger',
    firstSessionDate: stats?.firstSessionDate ?? extended?.from ?? null,
    computedAt: new Date().toISOString(),
    baseline: stats ? { source: 'stats-cache', through: stats.computedAt } : null,
    extended,
    coveredThrough: extended?.through ?? stats?.computedAt ?? null,
    totalSessions: stats?.totalSessions ?? null,
    totalMessages: stats?.totalMessages ?? null,
    models,
    totals,
    cost,
  };
}

let meter = { at: 0, result: null };
let meterInflight = null;
const meterSamples = [];

export async function readMeter(maxAgeMs = METER_TTL_MS) {
  if (meter.result && Date.now() - meter.at < maxAgeMs) return meter.result;
  if (!meterInflight) {
    meterInflight = fetchOauthUsage()
      .then((r) => {
        meter = { at: Date.now(), result: r };
        if (r.data) {
          meterSamples.push({
            t: meter.at,
            five: num(r.data.five_hour?.utilization),
            seven: num(r.data.seven_day?.utilization),
          });
          if (meterSamples.length > METER_SAMPLES) meterSamples.shift();
        }
        return r;
      })
      .finally(() => {
        meterInflight = null;
      });
  }
  return meterInflight;
}

export function getLastMeterResult() {
  return meter.result;
}

function applyMeter(quota, oauth) {
  if (!oauth?.data) return false;
  const five = oauthWindow(oauth.data.five_hour);
  const seven = oauthWindow(oauth.data.seven_day);
  if (five) quota.fiveHour = five;
  if (seven) quota.sevenDay = seven;
  quota.limits = oauthLimits(oauth.data.limits);
  quota.official = Boolean(five || seven) || quota.official;
  quota.meterAt = new Date(meter.at).toISOString();
  return Boolean(five || seven);
}

function meterForecast(resetsAtEpoch) {
  const pts = meterSamples.filter((s) => s.five !== null);
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  let i = pts.length - 1;
  while (i > 0 && pts[i - 1].five <= pts[i].five && last.t - pts[i - 1].t <= 60 * 60_000) i -= 1;
  const first = pts[i];
  const spanMin = (last.t - first.t) / 60_000;
  if (spanMin < 1 || last.five <= first.five) return null;
  const pctPerMinute = (last.five - first.five) / spanMin;
  const minutes = (100 - last.five) / pctPerMinute;
  const toReset = resetsAtEpoch ? (resetsAtEpoch * 1000 - last.t) / 60_000 : null;
  const exhausts = toReset === null || minutes < toReset;
  return {
    exhaustedAt: exhausts ? new Date(last.t + minutes * 60_000).toISOString() : null,
    minutesRemaining: exhausts ? Math.round(minutes * 10) / 10 : null,
    tokensRemaining: null,
    basis:
      `official meter — ${(last.five - first.five).toFixed(1)} points in ${Math.round(spanMin)} min` +
      (exhausts ? '' : '; it resets first'),
    pctPerMinute: Math.round(pctPerMinute * 1000) / 1000,
    estimated: true,
  };
}

export function overlayMeter(payload, oauth) {
  if (!oauth?.data || !payload) return payload;
  const quota = { ...payload.quota };
  applyMeter(quota, oauth);
  const burn = { ...payload.burn };
  if (burn.source !== 'claude-monitor') {
    burn.forecast = meterForecast(quota.fiveHour.resetsAtEpoch) ?? burn.forecast;
  }
  const estimates = payload.estimates.slice();
  if (burn.forecast && !estimates.includes('burn.forecast')) estimates.push('burn.forecast');
  return { ...payload, quota, burn, estimates };
}

const encodeProjectDir = (p) => p.replace(/[\\/:]/g, '-');

function knownProjects() {
  const map = new Map();
  for (const p of config.projects) map.set(encodeProjectDir(p.path), { name: p.name, path: p.path, known: true });
  for (const v of config.vaults) {
    const key = encodeProjectDir(v.path);
    if (!map.has(key)) map.set(key, { name: v.name, path: v.path, known: true });
  }
  return map;
}

function decodeProjectDir(dir) {
  const drive = /^([A-Za-z])--(.*)$/.exec(dir);
  if (drive) {
    return {
      name: drive[2].split('-').filter(Boolean).pop() || dir,
      path: `${drive[1]}:/${drive[2].replace(/-/g, '/')}`,
      known: false,
    };
  }
  return { name: dir, path: dir, known: false };
}

async function sessionProjectIndex() {
  const root = join(homedir(), '.claude', 'projects');
  const index = new Map();
  let dirs;
  try {
    dirs = await readdir(root, { withFileTypes: true });
  } catch {
    return { index, root, ok: false };
  }

  const walk = async (dir, projectDir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await walk(join(dir, entry.name), projectDir, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        index.set(entry.name.slice(0, -6), projectDir);
      }
    }
  };

  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    await walk(join(root, d.name), d.name, 0);
  }
  return { index, root, ok: true };
}

export function shapeWindow(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      usedPercentage: null,
      tokensUsed: null,
      tokenLimit: null,
      resetsAt: null,
      resetsAtEpoch: null,
      confidence: 'unknown',
      source: null,
      estimated: true,
    };
  }
  const confidence = typeof raw.confidence === 'string' ? raw.confidence : 'unknown';
  return {
    usedPercentage: num(raw.used_percentage),
    tokensUsed: num(raw.tokens_used),
    tokenLimit: num(raw.token_limit),
    resetsAt: typeof raw.resets_at === 'string' ? raw.resets_at : null,
    resetsAtEpoch: num(raw.resets_at_epoch),
    confidence,
    source: raw.source?.kind ?? null,
    estimated: confidence !== 'official',
  };
}

function shapeDaily(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      date: String(r.period ?? ''),
      inputTokens: num(r.inputTokens) ?? 0,
      outputTokens: num(r.outputTokens) ?? 0,
      cacheCreationTokens: num(r.cacheCreationTokens) ?? 0,
      cacheReadTokens: num(r.cacheReadTokens) ?? 0,
      totalTokens: num(r.totalTokens) ?? 0,
      costUsd: num(r.totalCost),
      models: Array.isArray(r.modelsUsed) ? r.modelsUsed : [],
    }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function shapeWeekly(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      week: String(r.period ?? ''),
      totalTokens: num(r.totalTokens) ?? 0,
      costUsd: num(r.totalCost),
      models: Array.isArray(r.modelsUsed) ? r.modelsUsed : [],
    }))
    .filter((r) => r.week)
    .sort((a, b) => a.week.localeCompare(b.week));
}

async function shapeProjects(sessions, vaultRoot, vaultLive) {
  if (!Array.isArray(sessions) || sessions.length === 0) return { projects: [], indexed: 0, unattributed: 0 };

  const { index } = await sessionProjectIndex();
  const known = knownProjects();
  const buckets = new Map();
  let unattributed = 0;

  for (const s of sessions) {
    const id = String(s.period ?? '');
    if (!id) continue;
    const dir = index.get(id);
    if (!dir) unattributed += 1;
    const key = dir ?? '(unattributed)';
    let bucket = buckets.get(key);
    if (!bucket) {
      const meta = dir ? (known.get(dir) ?? decodeProjectDir(dir)) : { name: '(unattributed)', path: '', known: false };
      bucket = {
        project: meta.name,
        path: meta.path,
        dir: dir ?? null,
        known: meta.known,
        sessions: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        lastActivity: null,
        topSession: null,
        topSessionCost: -1,
      };
      buckets.set(key, bucket);
    }
    bucket.sessions += 1;
    bucket.totalTokens += num(s.totalTokens) ?? 0;
    bucket.inputTokens += num(s.inputTokens) ?? 0;
    bucket.outputTokens += num(s.outputTokens) ?? 0;
    bucket.costUsd += num(s.totalCost) ?? 0;
    const last = s.metadata?.lastActivity;
    if (typeof last === 'string' && (!bucket.lastActivity || last > bucket.lastActivity)) bucket.lastActivity = last;
    const cost = num(s.totalCost) ?? 0;
    if (cost > bucket.topSessionCost) {
      bucket.topSessionCost = cost;
      bucket.topSession = id;
    }
  }

  const projects = [...buckets.values()].map((b) => {
    const noted = b.topSession && vaultLive.has(`${b.topSession}.md`);
    const notePath = noted ? posix.join('Wiki/sessions/live', `${b.topSession}.md`) : null;
    return {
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
      notePath,
      noteUri: notePath ? obsidianUri(vaultRoot, notePath) : null,
    };
  });

  projects.sort((a, b) => b.costUsd - a.costUsd);
  return { projects, indexed: index.size, unattributed };
}

export async function liveNoteNames() {
  const vault = config.vaults[0];
  if (!vault) return { names: new Set(), vaultRoot: null };
  try {
    const names = await readdir(join(vault.path, 'Wiki', 'sessions', 'live'));
    return { names: new Set(names), vaultRoot: vault.path };
  } catch {
    return { names: new Set(), vaultRoot: vault.path };
  }
}

export const EFFORT_NOTE = {
  title: 'Effort is the real cost dial',
  levels: ['low', 'medium', 'high', 'xhigh', 'max'],
  body:
    'Reasoning effort decides how many thinking tokens a turn spends before it answers. ' +
    'Switching model changes the per-token price; changing effort changes how many tokens ' +
    'there are, and that moves the bill far further. Set it per task with --effort or /effort — ' +
    'low for mechanical edits, max only when the thinking is the work.',
  flag: 'claude --effort <low|medium|high|xhigh|max>',
};

/** A fresh payload every call: nothing in it is shared, so a provider may edit its copy. */
export function emptyPayload(provider = 'claude') {
  return structuredClone({
    ok: true,
    ready: false,
    provider,
    generatedAt: null,
    quota: {
      plan: null,
      tier: null,
      official: false,
      meterAt: null,
      fiveHour: shapeWindow(null),
      sevenDay: shapeWindow(null),
      limits: [],
      capture: { installed: false, path: CAPTURE_PATH, capturedAt: null, ageMs: null, install: CAPTURE_INSTALL },
    },
    burn: { tokensPerMinute: null, costPerHour: null, estimated: true, source: null, forecast: null, block: null },
    daily: [],
    weekly: [],
    projects: [],
    totals: { totalTokens: null, costUsd: null, days: 0, sessions: 0, since: null },
    allTime: null,
    effort: EFFORT_NOTE,
    tools: [],
    estimates: [],
    warnings: [],
  });
}

export async function collectClaude() {
  const startedAt = Date.now();
  const payload = emptyPayload('claude');
  const cc = ccusageTool();
  const cm = monitorTool();

  const oauth = await readMeter(0);
  const monitorNeeded = !oauth.data || process.env.PSYCHE_CLAUDE_MONITOR_ALWAYS === '1';
  const skippedMonitor = {
    report: {
      name: 'claude-monitor',
      available: false,
      via: 'skipped',
      argv: null,
      ms: 0,
      error: 'skipped — the official meter answered; claude-monitor runs only as its fallback',
    },
    data: null,
  };

  const [stats, ledger, history, blocks, monitor, capture, live] = await Promise.all([
    readStatsCache(),
    readLedger(LEDGER_PATH),
    runJson(cc, ['daily', '--json', '--sections', 'daily,weekly,session']),
    runJson(cc, ['blocks', '--active', '--json']),
    monitorNeeded ? runJson(cm, ['--once', '--output', 'json', '--no-emoji', '--no-header']) : Promise.resolve(skippedMonitor),
    stat(CAPTURE_PATH).then(
      (s) => ({ at: s.mtime.toISOString(), ms: Date.now() - s.mtimeMs }),
      () => null,
    ),
    liveNoteNames(),
  ]);

  if (upsertLedger(ledger, history.data?.daily)) await writeLedger(LEDGER_PATH, ledger);
  const allTime = assembleAllTime(stats, ledger);

  payload.tools = [
    { ...oauth.report, call: 'GET oauth/usage' },
    { ...history.report, name: 'ccusage', call: 'daily --sections daily,weekly,session' },
    { ...blocks.report, name: 'ccusage', call: 'blocks --active' },
    { ...monitor.report, name: 'claude-monitor', call: '--once --output json' },
  ];

  if (monitor.data) {
    payload.quota.plan = typeof monitor.data.plan === 'string' ? monitor.data.plan : null;
    payload.quota.fiveHour = shapeWindow(monitor.data.limits?.five_hour);
    payload.quota.sevenDay = shapeWindow(monitor.data.limits?.seven_day);
    payload.quota.official = monitor.data.confidence === 'official';
  }

  applyMeter(payload.quota, oauth);
  if (oauth.creds?.subscriptionType) payload.quota.plan = oauth.creds.subscriptionType;
  payload.quota.tier = oauth.creds?.rateLimitTier ?? null;

  if (!payload.quota.official) {
    if (oauth.report.error && oauth.report.via !== 'disabled') {
      payload.warnings.push(`The official meter did not answer: ${oauth.report.error}.`);
    }
    if (!monitor.data && !cm.available) {
      payload.warnings.push(
        'claude-monitor is not installed either, so there is no rate-limit reading at all. `uvx claude-monitor` needs uv on PATH.',
      );
    }
  }

  Object.assign(payload.quota.capture, {
    installed: Boolean(capture),
    capturedAt: capture?.at ?? null,
    ageMs: capture ? Math.max(0, Math.round(capture.ms)) : null,
  });
  if (!capture && !payload.quota.official) {
    payload.warnings.push(
      'No statusline capture on disk either: the five-hour window is a local estimate and the seven-day window is unknown.',
    );
  }

  payload.allTime = allTime;

  const local = monitor.data?.local;
  if (local) {
    payload.burn.tokensPerMinute = num(local.burn_rate_tokens_per_minute);
    payload.burn.costPerHour = num(local.burn_rate_cost_per_hour);
    payload.burn.source = 'claude-monitor';
  }
  const forecast = monitor.data?.forecast;
  if (forecast) {
    payload.burn.forecast = {
      exhaustedAt: typeof forecast.predicted_tokens_exhausted_at === 'string' ? forecast.predicted_tokens_exhausted_at : null,
      minutesRemaining: num(forecast.minutes_remaining),
      tokensRemaining: num(forecast.tokens_remaining),
      basis: typeof forecast.basis === 'string' ? forecast.basis : null,
      estimated: true,
    };
  } else if (oauth.data) {
    payload.burn.forecast = meterForecast(payload.quota.fiveHour.resetsAtEpoch);
  }
  const block = Array.isArray(blocks.data?.blocks) ? blocks.data.blocks.find((b) => b?.isActive) : null;
  if (block) {
    payload.burn.block = {
      startTime: block.startTime ?? null,
      endTime: block.endTime ?? null,
      totalTokens: num(block.totalTokens),
      costUsd: num(block.costUSD),
      entries: num(block.entries),
      models: Array.isArray(block.models) ? block.models : [],
      tokensPerMinute: num(block.burnRate?.tokensPerMinute),
      costPerHour: num(block.burnRate?.costPerHour),
      projectedTokens: num(block.projection?.totalTokens),
      projectedCostUsd: num(block.projection?.totalCost),
      remainingMinutes: num(block.projection?.remainingMinutes),
      estimated: true,
      source: 'ccusage blocks',
    };
    if (payload.burn.tokensPerMinute === null) {
      payload.burn.tokensPerMinute = payload.burn.block.tokensPerMinute;
      payload.burn.costPerHour = payload.burn.block.costPerHour;
      payload.burn.source = 'ccusage blocks';
    }
  }

  const fullDaily = shapeDaily(history.data?.daily);
  payload.daily = fullDaily.slice(-HISTORY_DAYS);
  payload.weekly = shapeWeekly(history.data?.weekly);

  const grouped = await shapeProjects(history.data?.session, live.vaultRoot, live.names);
  payload.projects = grouped.projects;

  const totals = history.data?.totals;
  payload.totals = {
    totalTokens: num(totals?.totalTokens) ?? fullDaily.reduce((n, d) => n + d.totalTokens, 0),
    costUsd: num(totals?.totalCost) ?? null,
    days: fullDaily.length,
    sessions: Array.isArray(history.data?.session) ? history.data.session.length : 0,
    unattributedSessions: grouped.unattributed,
    since: fullDaily[0]?.date ?? null,
    chartDays: Math.min(HISTORY_DAYS, payload.daily.length),
  };

  const estimates = [];
  if (payload.quota.fiveHour.usedPercentage !== null && payload.quota.fiveHour.estimated) estimates.push('quota.fiveHour');
  if (payload.quota.sevenDay.usedPercentage !== null && payload.quota.sevenDay.estimated) estimates.push('quota.sevenDay');
  if (payload.burn.tokensPerMinute !== null) estimates.push('burn.tokensPerMinute');
  if (payload.burn.costPerHour !== null) estimates.push('burn.costPerHour');
  if (payload.burn.forecast) estimates.push('burn.forecast');
  if (payload.burn.block) estimates.push('burn.block');
  if (payload.daily.length) estimates.push('daily[].costUsd');
  if (payload.projects.length) estimates.push('projects[].costUsd');
  if (payload.allTime?.cost) estimates.push('allTime.cost');
  payload.estimates = estimates;

  payload.ready = Boolean(monitor.data || history.data || blocks.data);
  payload.generatedAt = new Date().toISOString();
  payload.ms = Date.now() - startedAt;
  return payload;
}
