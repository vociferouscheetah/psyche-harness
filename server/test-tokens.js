/**
 * test-tokens.js — the tokens gate: /api/tokens.
 *
 * The promise this route makes is not "the numbers are right" — nobody here can
 * verify Anthropic's meter. It is narrower and checkable:
 *
 *   1. SHAPE      the payload has every field whether or not a tool answered
 *   2. ABSENT     with both CLIs missing it is still 200, ok:true, all nulls
 *   3. PRESENT    with both CLIs answering, the numbers arrive intact
 *   4. LABELS     every window carries the tool's own confidence, and every
 *                 unmeasured number appears in `estimates`
 *   5. OFFICIAL   a statusline-sourced window is NOT labelled estimated, and a
 *                 locally-derived one always is. This is the whole point.
 *   6. BROKEN     a CLI that exits 1 or prints rubbish degrades to a reading of
 *                 null with a reason — never a 500, never a guess
 *   7. JOIN       ccusage sessions the machine cannot place land in the
 *                 unattributed bucket rather than being dropped or misfiled
 *   8. CACHE      a second call is served from cache; ?refresh=1 is not
 *
 * The CLIs are stubbed through PSYCHE_CCUSAGE_CMD / PSYCHE_CLAUDE_MONITOR_CMD
 * so the gate is deterministic and offline. An opt-in live report at the end
 * (PSYCHE_TEST_LIVE=1) exercises whatever is really installed and reports rather
 * than failing — this machine's tool inventory is not something a gate should assert.
 *
 *   pnpm test:tokens
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gate, sleep } from './test-lib.js';

const here = dirname(fileURLToPath(import.meta.url));
const BASE_PORT = Number(process.env.PSYCHE_TEST_PORT ?? 8941);

const CCUSAGE_FAKE = JSON.stringify([process.execPath, resolve(here, 'fixtures', 'ccusage-fake.mjs')]);
const MONITOR_FAKE = JSON.stringify([process.execPath, resolve(here, 'fixtures', 'claude-monitor-fake.mjs')]);

/**
 * Every deterministic scenario pins the two machine-state sources off: the
 * oauth meter would otherwise answer with THIS machine's real quota and the
 * stats cache with its real ledger, and a gate that asserts against live
 * account state asserts nothing. The two sources get scenarios of their own,
 * against fixtures, below.
 */
const HERMETIC = {
  PSYCHE_OAUTH_USAGE: 'off',
  PSYCHE_STATS_CACHE: 'none',
  PSYCHE_USAGE_LEDGER: 'none',
  PSYCHE_GEMINI_USAGE_LEDGER: 'none',
  // Antigravity and Grok read this machine's session folders unless told not to;
  // the multi-provider scenario below overrides both with fixtures.
  PSYCHE_GEMINI_BRAIN_DIR: 'none',
  PSYCHE_GROK_SESSIONS_DIR: 'none',
};

const { ok, bad, assert, note, finish } = gate();

/* --------------------------------------------------------------- harness -- */

let nextPort = BASE_PORT;

/** Boot a server with a given environment and return a client bound to it. */
async function withServer(env, fn) {
  const port = nextPort++;
  const server = spawn(process.execPath, [resolve(here, 'src', 'index.js')], {
    cwd: here,
    env: { ...process.env, PSYCHE_PORT: String(port), PSYCHE_TOKENS_TTL_MS: '60000', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));

  const base = `http://127.0.0.1:${port}`;
  const get = async (path) => {
    const res = await fetch(base + path);
    return { status: res.status, body: await res.json() };
  };

  const until = Date.now() + 20_000;
  let up = false;
  while (Date.now() < until) {
    try {
      if ((await get('/api/health')).body.ok) {
        up = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(150);
  }
  if (!up) {
    bad('server boot', `never came up on :${port}\n${log}`);
    server.kill();
    return;
  }

  try {
    await fn(get, port);
  } catch (err) {
    bad('harness', String(err?.stack || err));
  } finally {
    server.kill();
    await sleep(250);
  }
}

/**
 * The shape contract. Every scenario runs this, because the point of the empty
 * payload is that a page written against a full one never has to branch.
 */
function checkShape(label, body) {
  const missing = [];
  const need = (path) => {
    const parts = path.split('.');
    let cur = body;
    for (const p of parts) {
      if (cur === null || cur === undefined || !(p in cur)) {
        missing.push(path);
        return;
      }
      cur = cur[p];
    }
  };
  for (const path of [
    'ok',
    'ready',
    'generatedAt',
    'quota.plan',
    'quota.tier',
    'quota.official',
    'quota.limits',
    'quota.fiveHour.usedPercentage',
    'quota.fiveHour.confidence',
    'quota.fiveHour.estimated',
    'quota.sevenDay.usedPercentage',
    'quota.sevenDay.estimated',
    'quota.capture.installed',
    'quota.capture.path',
    'quota.capture.install',
    'allTime',
    'burn.tokensPerMinute',
    'burn.costPerHour',
    'burn.forecast',
    'burn.block',
    'daily',
    'weekly',
    'projects',
    'totals.totalTokens',
    'totals.days',
    'totals.sessions',
    'totals.since',
    'effort.levels',
    'effort.flag',
    'tools',
    'estimates',
    'warnings',
  ]) {
    need(path);
  }
  assert(missing.length === 0, `${label}: payload shape complete`, missing.length ? `missing ${missing.join(', ')}` : '');
  assert(Array.isArray(body.daily) && Array.isArray(body.projects) && Array.isArray(body.tools) && Array.isArray(body.estimates), `${label}: collections are arrays`);
}

/* ----------------------------------------------------------- 1. absent ---- */

async function testAbsent() {
  console.log('\n  1 · both CLIs absent');
  await withServer({ ...HERMETIC, PSYCHE_CCUSAGE_CMD: 'none', PSYCHE_CLAUDE_MONITOR_CMD: 'none' }, async (get) => {
    const { status, body } = await get('/api/tokens?wait=15000');
    assert(status === 200, 'absent: 200, not a 500', `status ${status}`);
    assert(body.ok === true, 'absent: ok:true — a quiet machine is not a broken one');
    checkShape('absent', body);
    assert(body.quota.fiveHour.usedPercentage === null, 'absent: five-hour reads null, not zero');
    assert(body.quota.sevenDay.usedPercentage === null, 'absent: seven-day reads null');
    assert(body.burn.tokensPerMinute === null, 'absent: burn rate reads null');
    assert(body.daily.length === 0 && body.projects.length === 0, 'absent: no history invented');
    assert(body.estimates.length === 0, 'absent: nothing claimed as an estimate either');
    assert(body.tools.length === 4 && body.tools.every((t) => t.available === false), 'absent: all four source calls report unavailable');
    assert(body.allTime === null, 'absent: no all-time ledger is invented');
    assert(
      body.tools.every((t) => typeof t.error === 'string' && t.error.length > 0),
      'absent: each unavailable tool says why',
      body.tools[0]?.error,
    );
    assert(body.warnings.length >= 1, 'absent: the page is told, in words', `${body.warnings.length} warnings`);
  });
}

/* ---------------------------------------------------------- 2. present ---- */

async function testPresentOfficial() {
  console.log('\n  2 · both CLIs answering, statusline capture official');
  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'official' },
    async (get) => {
      const { status, body } = await get('/api/tokens?wait=20000');
      assert(status === 200, 'present: 200');
      checkShape('present', body);
      assert(body.ready === true, 'present: ready:true');

      assert(body.quota.fiveHour.usedPercentage === 25.5, 'present: five-hour percentage arrives intact', String(body.quota.fiveHour.usedPercentage));
      assert(body.quota.sevenDay.usedPercentage === 50.5, 'present: seven-day percentage arrives intact');
      assert(body.quota.fiveHour.confidence === 'official', "present: window carries the tool's own confidence");
      assert(body.quota.fiveHour.estimated === false, 'OFFICIAL: a statusline window is NOT labelled estimated');
      assert(body.quota.sevenDay.estimated === false, 'OFFICIAL: the weekly window likewise');
      assert(body.quota.official === true, 'present: the payload says the reading is official');
      assert(body.quota.fiveHour.source === 'statusline', 'present: the source is named', String(body.quota.fiveHour.source));
      assert(
        !body.estimates.includes('quota.fiveHour') && !body.estimates.includes('quota.sevenDay'),
        'OFFICIAL: measured windows stay out of the estimates ledger',
      );

      assert(body.burn.tokensPerMinute === 2500000.5, 'present: burn rate arrives from claude-monitor');
      assert(body.burn.source === 'claude-monitor', 'present: burn rate names its source');
      assert(body.burn.forecast?.minutesRemaining === 60.5, 'present: the forecast arrives');
      assert(body.burn.block?.totalTokens === 100000000, 'present: the active ccusage block arrives');
      assert(body.burn.block?.projectedCostUsd === 500, 'present: the block projection arrives');
      assert(
        body.estimates.includes('burn.tokensPerMinute') && body.estimates.includes('burn.forecast') && body.estimates.includes('burn.block'),
        'LABELS: every burn number is in the estimates ledger',
        body.estimates.join(', '),
      );

      assert(body.daily.length === 3, 'present: daily history arrives', `${body.daily.length} rows`);
      assert(body.daily[0].date === '2026-01-01' && body.daily[2].date === '2026-01-03', 'present: daily rows are in date order');
      assert(body.weekly.length === 1, 'present: the weekly section arrives');
      assert(body.totals.sessions === 2, 'present: session count matches ccusage');
      assert(body.totals.since === '2026-01-01', 'present: totals name where the on-disk record begins', String(body.totals.since));
      assert(body.estimates.includes('daily[].costUsd'), "LABELS: ccusage's local pricing is called an estimate");

      // Two ids that exist nowhere on disk: they must be visible, not silently lost.
      const unattributed = body.projects.find((p) => p.project === '(unattributed)');
      assert(Boolean(unattributed), 'JOIN: sessions with no project directory get a bucket');
      assert(unattributed?.sessions === 2, 'JOIN: both fixture sessions land in it', String(unattributed?.sessions));
      assert(body.totals.unattributedSessions === 2, 'JOIN: the count is reported, not hidden');
      assert(
        Math.round(body.projects.reduce((n, p) => n + p.totalTokens, 0)) === 1000000000,
        'JOIN: grouping conserves the token total',
      );
      assert(
        body.projects.every((p) => p.noteUri === null || p.noteUri.startsWith('obsidian://open?vault=')),
        'JOIN: a project row either deep-links into the vault or links nowhere',
      );
    },
  );
}

/* ------------------------------------------------- 3. present, no capture -- */

async function testPresentLocalEstimate() {
  console.log('\n  3 · CLIs answering with no statusline hook installed');
  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'local' },
    async (get) => {
      const { body } = await get('/api/tokens?wait=20000');
      checkShape('local', body);
      assert(body.quota.fiveHour.usedPercentage === 45.5, 'local: the five-hour estimate is still shown');
      assert(body.quota.fiveHour.estimated === true, 'ESTIMATED: a locally-derived window is labelled');
      assert(body.quota.fiveHour.confidence === 'local_estimate', 'local: confidence carried through verbatim');
      assert(body.quota.official === false, 'local: the payload does not claim officialdom');
      assert(body.estimates.includes('quota.fiveHour'), 'ESTIMATED: it appears in the ledger the page renders from');

      assert(body.quota.sevenDay.usedPercentage === null, 'local: the weekly window is null, not a guess');
      assert(
        !body.estimates.includes('quota.sevenDay'),
        'local: an absent number is not listed as an estimate — there is nothing to label',
      );
      assert(body.quota.fiveHour.tokenLimit === 1000000, "local: the estimate's own denominator is shown");
      assert(
        typeof body.quota.capture.install?.settings?.statusLine?.command === 'string',
        'local: the payload carries the exact fix for making it official',
        body.quota.capture.install?.settings?.statusLine?.command,
      );
    },
  );
}

/* ------------------------------------------- 3b. the official meter -------- */

/**
 * The oauth/usage source, hermetically: a local stand-in serves the REAL
 * endpoint's shape and records the headers it was sent, and a fixture
 * credentials file supplies the token. This is the `/usage` parity the page
 * promises, so it is asserted end to end: precedence over the local estimate,
 * the per-model weekly row, the plan from the credential, and the expired-token
 * fallback.
 */
async function testOauthMeter() {
  console.log('\n  3b · the official meter — oauth/usage parity');

  const seen = { auth: null, beta: null };
  const fixture = http.createServer((req, res) => {
    seen.auth = req.headers.authorization ?? null;
    seen.beta = req.headers['anthropic-beta'] ?? null;
    if (req.url === '/expired') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        five_hour: { utilization: 40.0, resets_at: '2026-01-04T05:00:00.900000+00:00' },
        seven_day: { utilization: 69.0, resets_at: '2026-01-11T00:00:00.900000+00:00' },
        limits: [
          { kind: 'session', group: 'session', percent: 40, severity: 'normal', resets_at: '2026-01-04T05:00:00.900000+00:00', scope: null, is_active: false },
          { kind: 'weekly_all', group: 'weekly', percent: 69, severity: 'normal', resets_at: '2026-01-11T00:00:00.900000+00:00', scope: null, is_active: false },
          { kind: 'weekly_scoped', group: 'weekly', percent: 89, severity: 'warning', resets_at: '2026-01-10T23:59:59.900000+00:00', scope: { model: { id: null, display_name: 'Fable' }, surface: null }, is_active: true },
        ],
      }),
    );
  });
  await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const fx = `http://127.0.0.1:${fixture.address().port}`;
  const CREDS = resolve(here, 'fixtures', 'credentials-fake.json');

  try {
    await withServer(
      {
        ...HERMETIC,
        PSYCHE_OAUTH_USAGE: `${fx}/`,
        PSYCHE_CREDENTIALS_PATH: CREDS,
        PSYCHE_STATS_CACHE: 'none',
        PSYCHE_USAGE_LEDGER: 'none',
        PSYCHE_GEMINI_USAGE_LEDGER: 'none',
        PSYCHE_CCUSAGE_CMD: 'none',
        PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE,
        PSYCHE_FIXTURE_MODE: 'local',
      },
      async (get) => {
        const { body } = await get('/api/tokens?wait=20000');
        checkShape('oauth', body);
        assert(
          body.tools.find((t) => t.name === 'claude-monitor')?.via === 'skipped',
          'oauth: claude-monitor is NOT run while the meter answers — it is the fallback, not a second source',
          body.tools.find((t) => t.name === 'claude-monitor')?.error,
        );
        assert(typeof body.quota.meterAt === 'string', 'oauth: the reading carries the moment the meter was read');
        assert(
          body.quota.fiveHour.usedPercentage === 40 && body.quota.fiveHour.source === 'oauth',
          'oauth: the five-hour meter is /usage — 40%, source named',
          `${body.quota.fiveHour.usedPercentage}% · ${body.quota.fiveHour.source}`,
        );
        assert(
          body.quota.fiveHour.estimated === false && body.quota.fiveHour.confidence === 'official',
          'OFFICIAL: the oauth meter is a measurement, not an estimate',
        );
        assert(body.quota.sevenDay.usedPercentage === 69, 'oauth: the seven-day meter arrives');
        assert(body.quota.official === true, 'oauth: the payload claims officialdom — and may');
        assert(
          body.quota.fiveHour.usedPercentage !== 45.5,
          'PRECEDENCE: oauth outranks claude-monitor’s local estimate',
        );
        assert(
          body.quota.plan === 'max' && body.quota.tier === 'test_tier',
          'oauth: plan and tier come from the credential, not a guess',
          `${body.quota.plan} · ${body.quota.tier}`,
        );
        const scoped = body.quota.limits.find((l) => l.kind === 'weekly_scoped');
        assert(
          body.quota.limits.length === 3 &&
            scoped?.percent === 89 &&
            scoped?.severity === 'warning' &&
            scoped?.model === 'Fable' &&
            scoped?.active === true,
          'oauth: the per-model weekly meter arrives — the row nothing else reports',
          JSON.stringify(scoped),
        );
        assert(
          scoped?.resetsAtEpoch === Math.round(Date.parse('2026-01-10T23:59:59.900000+00:00') / 1000) &&
            body.quota.fiveHour.resetsAtEpoch === Math.round(Date.parse('2026-01-04T05:00:00.900000+00:00') / 1000),
          'oauth: reset epochs are SECONDS — the convention until() renders from',
          String(scoped?.resetsAtEpoch),
        );
        assert(
          !body.estimates.includes('quota.fiveHour') && !body.estimates.includes('quota.sevenDay'),
          'LABELS: measured windows stay out of the estimates ledger',
        );
        assert(
          seen.auth === 'Bearer psyche-test-token' && seen.beta === 'oauth-2025-04-20',
          'oauth: the request authenticates exactly the way /usage does',
          `${seen.auth ? 'bearer sent' : 'no auth'} · beta ${seen.beta}`,
        );
        const delta = (await get('/api/tokens?live=1')).body;
        assert(
          Array.isArray(delta.quota.limits) && delta.quota.limits.length === 3,
          'oauth: the ?live=1 delta carries the limits rows',
        );
      },
    );

    await withServer(
      {
        ...HERMETIC,
        PSYCHE_OAUTH_USAGE: `${fx}/expired`,
        PSYCHE_CREDENTIALS_PATH: CREDS,
        PSYCHE_STATS_CACHE: 'none',
        PSYCHE_USAGE_LEDGER: 'none',
        PSYCHE_GEMINI_USAGE_LEDGER: 'none',
        PSYCHE_CCUSAGE_CMD: 'none',
        PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE,
        PSYCHE_FIXTURE_MODE: 'local',
      },
      async (get) => {
        const { body } = await get('/api/tokens?wait=20000');
        assert(
          body.quota.fiveHour.usedPercentage === 45.5 && body.quota.fiveHour.estimated === true,
          'expired: falls back to the labelled estimate — never a guess dressed as a meter',
        );
        const row = body.tools.find((t) => t.name === 'oauth-usage');
        assert(
          /401/.test(row?.error ?? '') && /refreshes/.test(row?.error ?? ''),
          'expired: the reason names the fix',
          row?.error ?? '(no report)',
        );
        assert(
          body.warnings.some((w) => w.includes('official meter')),
          'expired: the page is told in words',
        );
      },
    );
  } finally {
    fixture.close();
  }
}

/* ------------------------------------------- 3c. the all-time ledger ------- */

async function testAllTime() {
  console.log('\n  3c · the all-time ledger — stats-cache');
  await withServer(
    {
      ...HERMETIC,
      PSYCHE_OAUTH_USAGE: 'off',
      PSYCHE_STATS_CACHE: resolve(here, 'fixtures', 'stats-cache-fake.json'),
      // Psyche's own ledger off: the assertions below are the fixture's exact
      // sums, and the real ledger would add this machine's days to them.
      PSYCHE_USAGE_LEDGER: 'none',
      PSYCHE_GEMINI_USAGE_LEDGER: 'none',
      PSYCHE_CCUSAGE_CMD: 'none',
      PSYCHE_CLAUDE_MONITOR_CMD: 'none',
    },
    async (get) => {
      const { body } = await get('/api/tokens?wait=15000');
      assert(body.allTime?.source === 'stats-cache', 'all-time: the ledger arrives');
      assert(
        body.allTime.totals.totalTokens === 1_011_100,
        'all-time: the grand total is the sum of every category of every model',
        String(body.allTime.totals.totalTokens),
      );
      assert(
        body.allTime.totals.outputTokens === 203_200 && body.allTime.totals.cacheReadTokens === 502_500,
        'all-time: the split survives — output and cache are not conflated',
      );
      assert(
        body.allTime.models.length === 3 && body.allTime.models[0].model === 'claude-fable-5',
        'all-time: models arrive sorted by weight',
      );
      assert(
        body.allTime.firstSessionDate === '2026-01-01T00:00:00.000Z' && body.allTime.totalSessions === 100,
        'all-time: the ledger keeps its provenance — first session, session count',
      );
      assert(
        !body.estimates.some((e) => e.startsWith('allTime.totals')),
        'all-time: the token counts are the CLI’s own — not listed as estimates',
      );

      /* -- the counterfactual: exact list-price arithmetic ------------------- */
      // fable-5 at $10/$50: in 100k=$1 · out 200k=$10 · read 500k@0.1x=$0.50 ·
      // write 200k@1.25x=$2.50 → $14.00 (1h write@2x would be $4.00)
      // haiku-4-5 at $1/$5: $0.0001 + $0.001 + $0.00005 + $0.000375 = $0.001525
      const close = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;
      const fable = body.allTime.models.find((m) => m.model === 'claude-fable-5');
      const mystery = body.allTime.models.find((m) => m.model === 'mystery-model-9');
      assert(close(fable?.costUsd, 14.0), 'cost: fable-5 prices to the dollar', String(fable?.costUsd));
      assert(
        close(body.allTime.cost.total5mUsd, 14.001525),
        'cost: the 5-minute-write total is exact list-price arithmetic',
        String(body.allTime.cost.total5mUsd),
      );
      assert(
        close(body.allTime.cost.total1hUsd, 15.50175),
        'cost: the 1-hour-write total is carried alongside, not averaged in',
        String(body.allTime.cost.total1hUsd),
      );
      assert(
        close(body.allTime.cost.outputUsd, 10.001) && close(body.allTime.cost.cacheReadUsd, 0.50005),
        'cost: the per-category split survives',
      );
      assert(
        mystery?.costUsd === null &&
          body.allTime.cost.unpriced.length === 1 &&
          body.allTime.cost.unpriced[0] === 'mystery-model-9',
        'cost: a model the rate card does not know is excluded and NAMED, never silently dropped',
        JSON.stringify(body.allTime.cost.unpriced),
      );
      assert(
        body.estimates.includes('allTime.cost'),
        'LABELS: the counterfactual is in the estimates ledger — list prices are not an invoice',
      );
    },
  );
}

/* ----------------------------------------------------------- 4. broken ---- */

async function testBroken() {
  console.log('\n  4 · CLIs present but failing');

  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'fail' },
    async (get) => {
      const { status, body } = await get('/api/tokens?wait=20000');
      assert(status === 200, 'exit 1: still 200');
      checkShape('exit-1', body);
      assert(body.quota.fiveHour.usedPercentage === null, 'exit 1: no quota reading is invented');
      assert(body.daily.length === 0, 'exit 1: no history is invented');
      assert(
        body.tools
          .filter((t) => t.via !== 'disabled')
          .every((t) => typeof t.error === 'string' && t.error.startsWith('exit 1')),
        'exit 1: every shell-out reports its exit code',
        body.tools.map((t) => t.error).join(' | '),
      );
    },
  );

  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'garbage' },
    async (get) => {
      const { status, body } = await get('/api/tokens?wait=20000');
      assert(status === 200, 'garbage: still 200');
      checkShape('garbage', body);
      assert(
        body.tools
          .filter((t) => t.via !== 'disabled')
          .every((t) => t.error === 'no JSON object in output'),
        'garbage: non-JSON output is named as such',
        body.tools.map((t) => t.error).join(' | '),
      );
    },
  );

  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'noise' },
    async (get) => {
      const { body } = await get('/api/tokens?wait=20000');
      assert(body.daily.length === 3, 'noise: a progress banner before the JSON is skipped, not fatal');
    },
  );

  await withServer({ ...HERMETIC, PSYCHE_CCUSAGE_CMD: '["definitely-not-a-real-binary-xyz"]', PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE }, async (get) => {
    const { status, body } = await get('/api/tokens?wait=20000');
    assert(status === 200, 'unspawnable: still 200');
    assert(body.quota.fiveHour.usedPercentage !== null, 'unspawnable: one dead tool does not take the others down');
    assert(
      body.tools.filter((t) => t.name === 'ccusage').every((t) => t.available === false),
      'unspawnable: the dead tool reports unavailable',
    );
  });
}

/* ------------------------------------------------------------ 5. cache ---- */

async function testCache() {
  console.log('\n  5 · cache and refresh');
  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'official' },
    async (get) => {
      const first = (await get('/api/tokens?wait=20000')).body;
      const second = (await get('/api/tokens?wait=20000')).body;
      assert(first.cached === false, 'cache: the cold read is not marked cached');
      assert(second.cached === true, 'cache: the second read is served from cache');
      assert(second.generatedAt === first.generatedAt, 'cache: and it is the same reading, not a re-run');

      const forced = (await get('/api/tokens?refresh=1&wait=20000')).body;
      assert(forced.cached === false, 'cache: ?refresh=1 bypasses it');
      assert(forced.generatedAt !== first.generatedAt, 'cache: and produces a new reading');

      const impatient = (await get('/api/tokens?refresh=1&wait=0')).body;
      assert(impatient.ok === true, 'cache: wait=0 still answers');
      assert(
        impatient.cached === true || impatient.refreshing === true,
        'cache: wait=0 returns cache-or-warming rather than blocking',
      );
    },
  );
}

/* ------------------------------------------------------------- 6. live ---- */

/**
 * Whatever is really installed on this machine. Reports; never fails the gate.
 * Opt-in (PSYCHE_TEST_LIVE=1): it calls the real usage meter with your credential,
 * fetches ccusage, and writes your real ledgers into .psyche/.
 */
async function testLive() {
  console.log('\n  6 · live tools on this machine');
  if (process.env.PSYCHE_TEST_LIVE !== '1') {
    note('live: skipped', 'set PSYCHE_TEST_LIVE=1 to read the real tools on this machine');
    return;
  }
  await withServer({}, async (get) => {
    const { status, body } = await get('/api/tokens?wait=90000');
    if (!assert(status === 200 && body.ok === true, 'live: /api/tokens answers 200 ok')) return;
    checkShape('live', body);
    for (const t of body.tools) {
      note(`live: ${t.name} ${t.call}`, t.available && !t.error ? `${t.via} · ${t.ms}ms` : `unavailable — ${t.error}`);
    }
    note('live: five-hour', body.quota.fiveHour.usedPercentage === null ? 'no reading' : `${body.quota.fiveHour.usedPercentage}% · ${body.quota.fiveHour.confidence}`);
    note('live: seven-day', body.quota.sevenDay.usedPercentage === null ? 'no reading' : `${body.quota.sevenDay.usedPercentage}% · ${body.quota.sevenDay.confidence}`);
    note('live: statusline capture', body.quota.capture.installed ? body.quota.capture.path : 'not installed');
    note('live: history', `${body.daily.length} days · ${body.projects.length} projects · ${body.totals.sessions} sessions`);
    assert(
      body.quota.fiveHour.usedPercentage === null || typeof body.quota.fiveHour.usedPercentage === 'number',
      'live: the five-hour reading is a number or nothing — never a string, never NaN',
    );
    assert(
      body.estimates.every((e) => typeof e === 'string' && e.length > 0),
      'live: the estimates ledger is well formed',
    );
  });
}

/* ------------------------------------------------- 7. the ?live=1 delta ---- */

/**
 * The delta the Tokens page polls every 30 seconds. Two properties matter and
 * both are load-bearing:
 *
 *   1. It NEVER blocks. A poller that waits on a cold `pnpm dlx ccusage` stalls
 *      the page it is supposed to be keeping alive, so a cold delta answers
 *      immediately with nulls and warms the cache behind the response.
 *   2. It still carries `estimates`. Every number on that page is labelled from
 *      that array; a delta that dropped it would render an inferred burn rate
 *      as though somebody upstream had measured it. That is the single failure
 *      this page exists to prevent, so it is asserted, not assumed.
 */
async function testLiveDelta() {
  console.log('\n  7 · the ?live=1 delta');
  await withServer(
    { ...HERMETIC, PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE, PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE, PSYCHE_FIXTURE_MODE: 'official' },
    async (get) => {
      /* -- cold: answers at once, invents nothing -------------------------- */
      const coldAt = Date.now();
      const cold = await get('/api/tokens?live=1');
      const coldMs = Date.now() - coldAt;
      assert(cold.status === 200 && cold.body.ok === true, 'delta: a cold ?live=1 answers 200 ok');
      assert(cold.body.live === true, 'delta: the payload says it is a delta');
      assert(coldMs < 2000, 'delta: and it does NOT block on the cold collect', `${coldMs}ms`);
      assert(cold.body.refreshing === true, 'delta: it reports that a read is running behind it');
      assert(
        cold.body.quota.fiveHour.usedPercentage === null && cold.body.burn.tokensPerMinute === null,
        'delta: a cold delta reads null — no number is invented to fill the gap',
      );

      /* -- warm: the real reading, and the shape the page needs ------------ */
      await get('/api/tokens?wait=20000');
      const { status, body } = await get('/api/tokens?live=1');
      assert(status === 200 && body.ok === true, 'delta: a warm ?live=1 answers 200 ok');
      assert(body.cached === true, 'delta: it is served from cache, never a fresh shell-out');
      assert(body.quota.fiveHour.usedPercentage === 25.5, 'delta: the five-hour window arrives intact');
      assert(body.quota.sevenDay.usedPercentage === 50.5, 'delta: the seven-day window arrives intact');
      assert(body.quota.official === true, 'delta: officialness survives the trip');
      assert(body.quota.fiveHour.estimated === false, 'delta: so does the estimated flag on each window');
      assert(body.burn.tokensPerMinute === 2500000.5, 'delta: the burn rate arrives');
      assert(body.burn.block?.totalTokens === 100000000, 'delta: so does the active block');
      assert(Array.isArray(body.daily), 'delta: the sparkline tail is an array');
      assert(body.daily.length <= 14, 'delta: and it is a tail, not the whole history', `${body.daily.length} rows`);
      assert(typeof body.generatedAt === 'string', 'delta: it names the reading it came from');

      /* -- THE LABEL LAW --------------------------------------------------- */
      assert(Array.isArray(body.estimates), 'delta: the estimates ledger rides along');
      assert(
        body.estimates.includes('burn.tokensPerMinute'),
        'LABELS: the delta still calls its burn rate an estimate',
        JSON.stringify(body.estimates),
      );
      const full = (await get('/api/tokens')).body;
      assert(
        JSON.stringify(body.estimates) === JSON.stringify(full.estimates),
        'LABELS: and it labels exactly what the full payload labels — no reading loses its tag on the fast path',
      );

      /* -- it is actually lighter ------------------------------------------ */
      const deltaBytes = JSON.stringify(body).length;
      const fullBytes = JSON.stringify(full).length;
      assert(deltaBytes < fullBytes, 'delta: it is smaller than the full payload', `${deltaBytes}B vs ${fullBytes}B`);
      assert(
        body.projects === undefined && body.tools === undefined && body.weekly === undefined,
        'delta: the static sections are dropped, not re-sent every 30s',
      );
      note('delta: body size', `${deltaBytes}B vs ${fullBytes}B full — ${(fullBytes / deltaBytes).toFixed(1)}x smaller`);

      /* -- and it did not disturb the full payload -------------------------- */
      checkShape('delta: full payload after a delta', full);
    },
  );
}

/* -------------------------------------- 8. multi-provider (Gemini & Grok) -- */

async function testMultiProviders() {
  console.log('\n  8 · multi-provider — Gemini & Grok hermetic fixtures');
  const tmp = mkdtempSync(join(tmpdir(), 'psyche-tokens-mh-'));
  const geminiBrain = join(tmp, 'brain');
  const geminiLedger = join(tmp, 'gemini-usage-ledger.json');
  const grokSessions = join(tmp, 'grok-sessions');

  try {
    mkdirSync(geminiBrain, { recursive: true });
    // SQLite conversation_summaries.db mapping gem-conv-1 and gem-conv-2 to C:/dev/my-app
    const dbPath = join(geminiBrain, 'conversation_summaries.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        step_count INTEGER,
        created_at TEXT,
        updated_at TEXT,
        workspace_uris TEXT,
        parent_conversation_id TEXT
      );
    `);
    const ins = db.prepare(`
      INSERT INTO conversation_summaries
      (conversation_id, title, step_count, created_at, updated_at, workspace_uris, parent_conversation_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run('gem-conv-1', 'Promo Argon Session', 2, '2026-10-24T10:00:00Z', '2026-10-24T10:00:05Z', '["file:///C:/dev/my-app"]', null);
    ins.run('gem-conv-2', 'Post-Promo Flash Session', 2, '2026-12-05T10:00:00Z', '2026-12-05T10:00:05Z', '["file:///C:/dev/my-app"]', null);
    db.close();

    // gem-conv-1 (2026-10-24, promo rate for gemini-4-argon-high)
    const conv1Logs = join(geminiBrain, 'gem-conv-1', '.system_generated', 'logs');
    mkdirSync(conv1Logs, { recursive: true });
    writeFileSync(
      join(conv1Logs, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-10-24T10:00:00Z',
          content: '<USER_SETTINGS_CHANGE>Model Selection from Gemini 3.8 Flash (Low) to Gemini 4 Argon (High)</USER_SETTINGS_CHANGE>\nHello',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-10-24T10:00:05Z',
          content: 'Done.',
          usage: {
            input_tokens: 100000,
            output_tokens: 10000,
            thinking_tokens: 5000,
            cache_read_tokens: 20000,
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    // gem-conv-2 (2026-12-05, post-promo rate for gemini-3.8-flash-low)
    const conv2Logs = join(geminiBrain, 'gem-conv-2', '.system_generated', 'logs');
    mkdirSync(conv2Logs, { recursive: true });
    writeFileSync(
      join(conv2Logs, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-05T10:00:00Z',
          content: '<USER_SETTINGS_CHANGE>Model Selection from Gemini 4 Argon (High) to Gemini 3.8 Flash (Low)</USER_SETTINGS_CHANGE>\nRun fast',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-05T10:00:05Z',
          content: 'Fast reply.',
          usage: {
            input_tokens: 100000,
            output_tokens: 20000,
            thinking_tokens: 0,
            cache_read_tokens: 0,
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    // gem-conv-3 (2026-11-20): the shape agy writes today — flat token fields, a `model`
    // on the record, a CHECKPOINT (the compaction call) inheriting it, then Claude served
    // inside Antigravity. Not in conversation_summaries.db, so it stays unattributed.
    const conv3Logs = join(geminiBrain, 'gem-conv-3', '.system_generated', 'logs');
    mkdirSync(conv3Logs, { recursive: true });
    const at = (s) => `2026-11-20T10:00:0${s}Z`;
    writeFileSync(
      join(conv3Logs, 'transcript.jsonl'),
      [
        { step_index: 0, type: 'USER_INPUT', created_at: at(0), content: 'Go' },
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: at(1), model: 'gemini-4-carbon-high', input_tokens: 1000, cache_read_tokens: 50000, output_tokens: 2000 },
        { step_index: 2, type: 'CHECKPOINT', created_at: at(2), input_tokens: 500, cache_read_tokens: 60000, output_tokens: 300 },
        { step_index: 3, type: 'PLANNER_RESPONSE', created_at: at(3), model: 'claude-opus-5-5-high', input_tokens: 2000, cache_read_tokens: 70000, output_tokens: 1000 },
        { step_index: 4, type: 'PLANNER_RESPONSE', created_at: at(4), model: 'claude-opus-5-5-high', input_tokens: 500, cache_read_tokens: 90000, output_tokens: 100 },
      ].map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf8',
    );

    // Grok session fixture
    const grokSessDir = join(grokSessions, 'C--dev-my-app', 'grok-sess-1');
    mkdirSync(grokSessDir, { recursive: true });
    writeFileSync(
      join(grokSessDir, 'summary.json'),
      JSON.stringify({
        sessionId: 'grok-sess-1',
        createdAt: '2026-10-24T12:00:00Z',
        updatedAt: '2026-10-24T12:05:00Z',
        info: { cwd: 'C:\\dev\\my-app', model: 'grok-4.20-0309-reasoning' },
      }),
      'utf8',
    );
    writeFileSync(
      join(grokSessDir, 'usage.json'),
      JSON.stringify({
        session: {
          inputTokens: 50000,
          outputTokens: 10000,
          cachedReadTokens: 10000,
          reasoningTokens: 2000,
          costUsdTicks: 1250000000,
        },
        turns: [
          {
            turnId: 1,
            endedAt: '2026-10-24T12:05:00Z',
            inputTokens: 50000,
            outputTokens: 10000,
            cachedReadTokens: 10000,
            reasoningTokens: 2000,
            costUsdTicks: 1250000000,
            modelUsage: {
              'grok-4.20-0309-reasoning': {
                inputTokens: 50000,
                outputTokens: 10000,
                cachedReadTokens: 10000,
                reasoningTokens: 2000,
                costUsdTicks: 1250000000,
              },
            },
          },
        ],
      }),
      'utf8',
    );

    await withServer(
      {
        ...HERMETIC,
        PSYCHE_CCUSAGE_CMD: CCUSAGE_FAKE,
        PSYCHE_CLAUDE_MONITOR_CMD: MONITOR_FAKE,
        PSYCHE_FIXTURE_MODE: 'official',
        PSYCHE_GEMINI_BRAIN_DIR: geminiBrain,
        PSYCHE_GEMINI_USAGE_LEDGER: geminiLedger,
        PSYCHE_GROK_SESSIONS_DIR: grokSessions,
      },
      async (get) => {
        const { status, body } = await get('/api/tokens?wait=20000');
        assert(status === 200 && body.ok === true, 'multi: /api/tokens answers 200 ok');
        checkShape('multi: top-level claude', body);
        assert(
          Boolean(body.providers?.claude && body.providers?.gemini && body.providers?.grok),
          'multi: providers.claude, providers.gemini, and providers.grok are attached alongside top-level',
        );
        checkShape('multi: providers.gemini', body.providers.gemini);
        checkShape('multi: providers.grok', body.providers.grok);
        const why = (p) => p.quota.capture.install.why;
        assert(
          /oauth meter/.test(why(body.providers.claude)) &&
            why(body.providers.claude) !== why(body.providers.gemini) &&
            why(body.providers.claude) !== why(body.providers.grok),
          "multi: each provider's capture hint is its own — Claude's never shows Gemini's or Grok's sentence",
          ['claude', 'gemini', 'grok'].map((k) => why(body.providers[k])).join(' | '),
        );

        // Gemini assertions
        const gem = body.providers.gemini;
        assert(gem.allTime?.totals.totalTokens === 527400, 'gemini: allTime totalTokens sums all three conversations, CHECKPOINT included (130k + 120k + 277.4k)', String(gem.allTime?.totals.totalTokens));
        const argonRow = gem.allTime?.models.find((m) => m.model === 'gemini-4-argon-high');
        const flashRow = gem.allTime?.models.find((m) => m.model === 'gemini-3.8-flash-low');
        assert(
          Boolean(argonRow && flashRow),
          'gemini: inline <USER_SETTINGS_CHANGE> display names normalize to canonical slugs',
          gem.allTime?.models.map((m) => m.model).join(', '),
        );
        // Google's page, read 2026-11-30 (aistudio.google.com/docs/pricing, Standard tier):
        // Argon on 2026-10-24: 100k in @ $2/M ($0.20) + 10k out @ $10/M ($0.10) + 20k cached @ $0.10/M ($0.002) = $0.302
        // 3.8 Flash on 2026-12-05 (its rise is 2027-01-01): 100k in @ $0.75/M + 20k out @ $3.75/M = $0.15
        // Carbon on 2026-11-20, the CHECKPOINT inheriting it: (1k@2 + 2k@10 + 50k@0.10) + (0.5k@2 + 0.3k@10 + 60k@0.10) = $0.037
        // Claude inside Antigravity at Anthropic's rate: (2k@5 + 1k@25 + 70k cached @ $0.50/M = $0.07)
        //   + (0.5k@5 + 0.1k@25 + 90k@0.50 = $0.05) + the write premium on the 20k its first call
        //   left in the cache (seen as the next call's growth, 70k -> 90k) at 1.25x-1x of $5/M = $0.025
        // Estimated writes: 50k->60k and 60k->70k (credited to carbon, no premium) + 20k = 40k
        const close = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-6;
        assert(close(argonRow?.costUsd, 0.302), 'gemini: 2026-10-24 Argon at its pre-2026-12-01 rate ($0.302)', String(argonRow?.costUsd));
        assert(close(flashRow?.costUsd, 0.15), "gemini: 2026-12-05 Flash at Google's listed $0.75/$3.75 ($0.15)", String(flashRow?.costUsd));
        const carbonRow = gem.allTime?.models.find((m) => m.model === 'gemini-4-carbon-high');
        const opusRow = gem.allTime?.models.find((m) => m.model === 'claude-opus-5-5-high');
        assert(
          carbonRow?.totalTokens === 113800 && close(carbonRow?.costUsd, 0.037),
          'gemini: a CHECKPOINT is counted and priced under the model it inherits ($0.037)',
          `${carbonRow?.totalTokens} tok · $${carbonRow?.costUsd}`,
        );
        assert(close(opusRow?.costUsd, 0.145), "gemini: Claude inside Antigravity at Anthropic's rate, write premium included ($0.145)", String(opusRow?.costUsd));
        assert(close(gem.allTime?.cost.total5mUsd, 0.634), 'gemini: allTime cost sums every priced row ($0.634)', String(gem.allTime?.cost.total5mUsd));
        assert(
          gem.allTime?.estimatedCacheWrites?.tokens === 40000 &&
            close(gem.allTime.estimatedCacheWrites.costUsd, 0.025) &&
            close(gem.allTime.cost.cacheWrite5mUsd, 0.025) &&
            gem.estimates.includes('allTime.estimatedCacheWrites'),
          "gemini: cache writes estimated from prefix growth (40k); only Claude's write premium costs anything ($0.025)",
          JSON.stringify(gem.allTime?.estimatedCacheWrites),
        );
        // Savings: every cached read priced as fresh input instead — argon 20k x 1.90 + carbon 110k x 1.90 + claude 160k x 4.50
        assert(close(gem.allTime?.cost.cacheSavingsUsd, 0.967), 'gemini: what caching saved is reported ($0.967)', String(gem.allTime?.cost.cacheSavingsUsd));
        assert(
          gem.quota.fiveHour.usedPercentage === null &&
            gem.quota.sevenDay.usedPercentage === null &&
            !gem.estimates.includes('quota.fiveHour') &&
            !gem.estimates.includes('quota.sevenDay'),
          'gemini: null subscription windows are NOT listed in estimates[] (Rule 1)',
        );
        assert(
          gem.estimates.includes('daily[].costUsd') &&
            gem.estimates.includes('projects[].costUsd') &&
            gem.estimates.includes('allTime.cost'),
          'gemini: provisional rate-card USD fields are listed in estimates[]',
        );
        assert(
          gem.projects.some((p) => p.project === 'my-app' && p.sessions === 2),
          'gemini: conversation_summaries.db workspace_uris attributes sessions to my-app',
        );

        // Monotonic ledger survival after deleting gem-conv-1 from disk
        rmSync(join(geminiBrain, 'gem-conv-1'), { recursive: true, force: true });
        const gemAfter = (await get('/api/tokens?provider=gemini&refresh=1&wait=20000')).body;
        assert(
          gemAfter.allTime?.totals.totalTokens === 527400,
          'gemini: monotonic ledger preserves pruned brain directory totals (527,400 tokens)',
          String(gemAfter.allTime?.totals.totalTokens),
        );

        // Grok assertions
        const grok = body.providers.grok;
        assert(grok.allTime?.totals.totalTokens === 60000, 'grok: totalTokens sums input (50k) + output (10k)', String(grok.allTime?.totals.totalTokens));
        assert(close(grok.allTime?.cost.total5mUsd, 0.125), 'grok: costUsdTicks (1,250,000,000 / 1e10) converts to $0.125', String(grok.allTime?.cost.total5mUsd));
        assert(
          !grok.estimates.includes('daily[].costUsd') &&
            !grok.estimates.includes('projects[].costUsd') &&
            !grok.estimates.includes('allTime.cost'),
          'grok: billed USD from costUsdTicks is NOT listed in estimates[]',
          JSON.stringify(grok.estimates),
        );
        assert(
          grok.quota.fiveHour.usedPercentage === null &&
            !grok.estimates.includes('quota.fiveHour') &&
            !grok.estimates.includes('quota.sevenDay'),
          'grok: null subscription windows are NOT listed in estimates[]',
        );
        assert(
          grok.projects.some((p) => p.project === 'my-app' && p.sessions === 1),
          'grok: summary.json info.cwd attributes session to my-app',
        );
      },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/* -------------------------------------------------------------- runner ---- */

async function main() {
  console.log(`\n  psyche tokens gate — /api/tokens`);
  console.log(`  node ${process.version} · test servers from :${BASE_PORT}`);

  await testAbsent();
  await testPresentOfficial();
  await testPresentLocalEstimate();
  await testOauthMeter();
  await testAllTime();
  await testBroken();
  await testCache();
  await testLive();
  await testLiveDelta();
  await testMultiProviders();

  finish('tokens gate green — the quota reads, and nothing unmeasured is unlabelled.');
}

void main();
