import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Panel } from '../components/Panel';
import { SectionHead } from '../components/SectionHead';
import {
  getJSON,
  getTokens,
  type DailyRow,
  type Health,
  type QuotaLimit,
  type QuotaWindow,
  type TokensPayload,
} from '../lib/api';
import { compactNumber, percent, relativeTime, until, usd, DASH } from '../lib/format';

/**
 * V. — TOKENS
 *
 * The quota instrument. Two candy-stripe bars for the windows Anthropic meters
 * you on, the burn trace underneath them, and the two ledgers that keep the
 * page honest: what every number came from, and which of them nobody measured.
 *
 * **The rule this page exists to obey.** `rate_limits.five_hour` and
 * `seven_day` reach a machine through two channels only — the oauth usage
 * endpoint that `/usage` reads, and the JSON Claude Code pipes to a statusline
 * command. Without either, the five-hour window is a local estimate and the
 * seven-day window is not knowable at all. So an estimated bar is drawn
 * *hollow* and tagged ESTIMATED in gold, an unknown one is drawn empty and says
 * NO SOURCE, and the panel shows the exact settings.json stanza that would turn
 * the reading real. A quota bar that looks confident about a number it invented
 * is the worst thing this app could ship.
 *
 * The page composes on the 12-column instrument grid, and the burn rate is
 * LIVE: a 30-second poll of the `?live=1` delta, a sweep across the trace on
 * every read, and a one-shot glow on any value that actually changed. Nothing
 * else moves — a still page with one live instrument reads as alive; a page
 * where everything animates reads as a screensaver.
 */

/* ------------------------------------------------------------ the wire ----- */

export type ProviderId = 'claude' | 'gemini' | 'grok' | 'all';

type MeterId = Exclude<ProviderId, 'all'>;
const METERS: MeterId[] = ['claude', 'gemini', 'grok'];

/**
 * The mark each agent CLI paints on its own first frame, captured from a real
 * ConPTY and reproduced glyph for glyph. Only the COLOUR is ours: Claude's
 * terracotta `#d77757` and Antigravity's warm 256-colour gradient would each
 * break the palette, so a mark renders as accent fill with a glow. Grok's CLI
 * paints no logo (grok 1.0.77's first frame is a sign-in prompt), so Grok's
 * mark is DRAWN — the slashed ring of its logo, rasterized at the half-block
 * scale the other two paint at, the ring cut where the slash leaves it.
 */
const PROVIDER_MARK: Record<MeterId, string[]> = {
  claude: [' ▐▛███▛█', '▝▜██████▀', ' ▝▝   ▝▝'],
  gemini: [
    '     ▄▀▀▄',
    '    ▀▀▀▀▀▀',
    '   ▀▀▀▀▀▀▀▀',
    '  ▄▀▀    ▀▀▄',
    ' ▄▀▀      ▀▀▄',
  ],
  grok: [' ▄▄▀▀▀   ▄█▀', '▄▀    ▄█▀', '█   ▄█▀ █', '▀▄█▀   █', ' ▀▀▄▄▄▀'],
};

const PROVIDER_WHO: Record<MeterId, string> = {
  claude: 'anthropic · claude code',
  gemini: 'google · antigravity',
  grok: 'xai · grok build',
};

function ProviderMark({ id }: { id: MeterId }) {
  return (
    <pre className="pmark" role="img" aria-label={PROVIDER_WHO[id]}>
      {PROVIDER_MARK[id].join('\n')}
    </pre>
  );
}

/**
 * The `?live=1` delta. It carries what moves between two reads thirty seconds
 * apart and drops what does not — no per-project table, no tool inventory, no
 * install stanza. `estimates` rides along because every number on this page is
 * labelled from it (see the merge below).
 */
interface TokensLive {
  ok: boolean;
  live: true;
  ready: boolean;
  provider?: ProviderId;
  generatedAt: string | null;
  quota: {
    plan: string | null;
    tier: string | null;
    official: boolean;
    meterAt?: string | null;
    fiveHour: QuotaWindow;
    sevenDay: QuotaWindow;
    limits: QuotaLimit[];
  };
  burn: TokensPayload['burn'];
  daily: DailyRow[];
  totals: TokensPayload['totals'];
  estimates: string[];
  warnings: string[];
  cached: boolean;
  stale: boolean;
  refreshing: boolean;
  ageMs: number | null;
}

const getTokensLive = (provider: MeterId, signal?: AbortSignal) =>
  getJSON<TokensLive>(`/api/tokens?live=1&provider=${provider}`, signal);

/**
 * Fold a 14-day delta into the 30-day history.
 *
 * Splicing by date rather than replacing is the whole point: the delta is a
 * TAIL, and assigning it straight to `daily` would shrink the trace from thirty
 * days to fourteen on the first poll — a chart that quietly changes its own
 * x-domain while you watch it.
 */
function spliceDaily(base: DailyRow[], tail: DailyRow[]): DailyRow[] {
  if (!tail.length) return base;
  const byDate = new Map(base.map((d) => [d.date, d]));
  for (const d of tail) byDate.set(d.date, d);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Merge a delta onto the last full read, preserving everything it omits. */
function mergeLive(prev: TokensPayload, live: TokensLive): TokensPayload {
  return {
    ...prev,
    ready: live.ready || prev.ready,
    generatedAt: live.generatedAt ?? prev.generatedAt,
    cached: live.cached,
    stale: live.stale,
    refreshing: live.refreshing,
    ageMs: live.ageMs,
    quota: {
      ...prev.quota, // keeps `capture` — the delta does not carry it
      plan: live.quota.plan,
      tier: live.quota.tier,
      official: live.quota.official,
      meterAt: live.quota.meterAt ?? prev.quota.meterAt ?? null,
      fiveHour: live.quota.fiveHour,
      sevenDay: live.quota.sevenDay,
      limits: live.quota.limits,
    },
    burn: live.burn,
    daily: spliceDaily(prev.daily, live.daily),
    totals: { ...prev.totals, ...live.totals },
    // The label ledger is taken from the delta wholesale. If a reading stopped
    // being an estimate between reads, the page must stop calling it one.
    estimates: live.estimates,
    warnings: live.warnings,
  };
}

/* ---------------------------------------------------------- the ticker ----- */

/** Calendar days from a YYYY-MM-DD (or ISO) date to today, in local time —
    a ledger that covers today is 0 behind, whatever the hour. */
function daysBehind(date: string): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - Date.UTC(y, m - 1, d)) / 86_400_000));
}

/**
 * A value that flashes once when it changes.
 *
 * `key` is the mechanism: changing it remounts the span, which restarts the
 * `tick-in` animation. A CSS class alone would only fire the first time.
 */
function Ticker({ value, className }: { value: string; className?: string }) {
  const [n, setN] = useState(0);
  const prev = useRef(value);
  useEffect(() => {
    if (prev.current !== value) {
      prev.current = value;
      setN((x) => x + 1);
    }
  }, [value]);
  return (
    <span key={n} className={n ? `${className ?? ''} tick-in`.trim() : className}>
      {value}
    </span>
  );
}

/* ------------------------------------------------------------ the bars ---- */

function QuotaBar({ label, window: w, hint }: { label: string; window: QuotaWindow; hint: string }) {
  const pct = w.usedPercentage;
  const known = pct !== null;
  const measured = known && !w.estimated;

  return (
    <div className="qbar">
      {/* Gold numeral, then 14px of air, then the bar: the two must never
          meet as adjacent fine detail. */}
      <div className="qbar__head">
        <span className="qbar__label">{label}</span>
        {known ? (
          <span className={measured ? 'qbar__tag qbar__tag--measured' : 'qbar__tag'}>
            {measured ? 'measured' : 'estimated'}
          </span>
        ) : (
          <span className="qbar__tag">no source</span>
        )}
        {known ? (
          <span className="qbar__pct">
            <Ticker value={percent(pct)} />
            <span>%</span>
          </span>
        ) : (
          <span className="qbar__pct qbar__pct--none">{DASH}</span>
        )}
      </div>

      <div className="qbar__track">
        {known ? (
          <div
            className={measured ? 'qbar__fill' : 'qbar__fill qbar__fill--estimated'}
            style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
          />
        ) : null}
        <div className="qbar__ticks">
          <span className="qbar__tick" />
          <span className="qbar__tick" />
          <span className="qbar__tick" />
          <span className="qbar__tick" />
        </div>
      </div>

      <div className="qbar__foot">
        <span>
          {w.tokensUsed !== null && w.tokenLimit !== null ? (
            <>
              <span className="num">{compactNumber(w.tokensUsed)}</span>
              <span className="faint"> of </span>
              <span className="num">{compactNumber(w.tokenLimit)}</span>
              <span className="faint"> tokens</span>
            </>
          ) : (
            <span className="faint">{hint}</span>
          )}
        </span>
        <span className="qbar__reset">
          {w.resetsAtEpoch !== null ? (
            <>
              <span className="faint">resets in </span>
              <span className="num">{until(w.resetsAtEpoch)}</span>
            </>
          ) : (
            <span className="faint">reset unknown</span>
          )}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ sparkline ---- */

/**
 * Fourteen days of totals, thumbnail size, inside the readout.
 *
 * One series, so no legend — the label above it names the thing (dataviz: a
 * single series needs no legend box). The newest sample is direct-labelled by
 * the burning value beside it, so no number is printed on the plot itself.
 */
function Spark({ daily }: { daily: DailyRow[] }) {
  const rows = daily.slice(-14);
  const d = useMemo(() => {
    if (rows.length < 2) return null;
    const W = 100;
    const H = 26;
    const max = Math.max(...rows.map((r) => r.totalTokens), 1);
    const step = W / (rows.length - 1);
    const pts = rows.map((r, i) => [i * step, H - (r.totalTokens / max) * (H - 3) - 1.5] as const);
    return {
      line: pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
      last: pts[pts.length - 1],
      W,
      H,
    };
  }, [rows]);

  if (!d) return null;
  return (
    <svg
      className="spark"
      viewBox={`0 0 ${d.W} ${d.H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`daily tokens, last ${rows.length} days`}
    >
      <path className="spark__line" d={d.line} vectorEffect="non-scaling-stroke" />
      <circle className="spark__last" cx={d.last[0]} cy={d.last[1]} r={1.8} />
    </svg>
  );
}

/* --------------------------------------------------------- the burn line -- */

/**
 * Daily tokens as a trace. Deliberately plain: a hairline grid, one accent
 * stroke, no axis text inside the SVG. The plot scales non-uniformly to the
 * panel width, so the stroke is `non-scaling-stroke` and every label lives in
 * HTML beside it, where the type system still applies.
 *
 * One series and one hue, on the pure-black `--ground` the design reserves for
 * instrument surfaces. Gold appears on this panel only as TEXT (the peak, the
 * currency values) — never as a second series.
 *
 * Hover is not optional on an HTML chart: a crosshair and a tooltip, plus a
 * table view underneath for anyone who cannot use either.
 */
function BurnTrace({ daily, sweeping }: { daily: DailyRow[]; sweeping: boolean }) {
  const W = 600;
  const H = 190;
  const pad = 6;
  const [hover, setHover] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const { line, area, pts, peak } = useMemo(() => {
    if (daily.length < 2)
      return { line: '', area: '', pts: [] as [number, number][], peak: 0 };
    const max = Math.max(...daily.map((d) => d.totalTokens), 1);
    const step = (W - pad * 2) / (daily.length - 1);
    const p: [number, number][] = daily.map((d, i) => [
      pad + i * step,
      H - pad - (d.totalTokens / max) * (H - pad * 2),
    ]);
    return {
      line: p.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' '),
      area: `M${pad},${H - pad} ${p
        .map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`)
        .join(' ')} L${(W - pad).toFixed(1)},${H - pad} Z`,
      pts: p,
      peak: max,
    };
  }, [daily]);

  const onMove = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const el = boxRef.current;
      if (!el || daily.length < 2) return;
      const rect = el.getBoundingClientRect();
      const f = (e.clientX - rect.left) / rect.width;
      setHover(Math.max(0, Math.min(daily.length - 1, Math.round(f * (daily.length - 1)))));
    },
    [daily.length],
  );

  if (daily.length < 2) return <p className="stub">Not enough history to draw a trace yet.</p>;

  const at = hover === null ? null : daily[hover];
  const cursorPct = hover === null ? 0 : (hover / (daily.length - 1)) * 100;

  return (
    <div className="burn__plot">
      <div
        className={sweeping ? 'trace is-sweeping' : 'trace'}
        ref={boxRef}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="daily token totals"
        >
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              className="trace__grid"
              x1={0}
              x2={W}
              y1={H * f}
              y2={H * f}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path className="trace__area" d={area} />
          <path className="trace__line" d={line} vectorEffect="non-scaling-stroke" />
          {pts.length ? (
            <circle className="trace__last" cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={2.5} />
          ) : null}
          {hover !== null && pts[hover] ? (
            <circle className="trace__cursordot" cx={pts[hover][0]} cy={pts[hover][1]} r={4} />
          ) : null}
        </svg>

        <span className="trace__sweep" />
        {hover !== null ? <span className="trace__cursor" style={{ left: `${cursorPct}%` }} /> : null}

        <span className="trace__peak">
          peak <b>{compactNumber(peak)}</b> tok/day
        </span>

        {at ? (
          <div
            className="trace__tip"
            style={{ left: `${cursorPct}%` }}
            // The tooltip must not swallow the mousemove that positions it.
            aria-hidden
          >
            <span className="trace__tipdate">{at.date}</span>
            <span className="trace__tipval">{compactNumber(at.totalTokens)} tok</span>
            <span className="trace__tipcost">{usd(at.costUsd)}</span>
          </div>
        ) : null}
      </div>

      <div className="trace__axis">
        <span>{daily[0]?.date}</span>
        <span>{daily[daily.length - 1]?.date}</span>
      </div>

      {/* The table view. A chart is not the only way to read a number. */}
      <details className="dtable">
        <summary>{daily.length} days as a table</summary>
        <div className="dtable__scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Tokens</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {[...daily].reverse().map((d) => (
                <tr key={d.date}>
                  <td>{d.date}</td>
                  <td className="dtable__n">{compactNumber(d.totalTokens)}</td>
                  <td className="dtable__c">{usd(d.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/* --------------------------------------------------------------- page ----- */

/** The full read shells out to two CLIs. The static half rarely moves. */
const FULL_POLL_MS = 300_000;
/** The delta is cache-served and never blocks, so it may run often. */
const LIVE_POLL_MS = 30_000;
const SWEEP_MS = 1100;

export default function Tokens({ health }: { health: Health | null }) {
  const [payload, setPayload] = useState<TokensPayload | null>(null);
  const [provider, setProvider] = useState<ProviderId>('claude');
  /* `all` adds the summary cell on top and binds everything below it to Claude,
     the meter with the official windows. */
  const meter: MeterId = provider === 'all' ? 'claude' : provider;
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [liveAt, setLiveAt] = useState<number | null>(null);
  const alive = useRef(true);

  const load = useCallback(async (refresh = false, wait = 60_000) => {
    setBusy(true);
    try {
      const next = await getTokens({ wait, refresh });
      if (!alive.current) return;
      // A read that carries no reading must never paint over one that does —
      // that is the only way the short read below can hurt.
      setPayload((prev) => (prev && !next.ready ? prev : next));
      setErr(null);
    } catch (e) {
      if (alive.current) setErr(e instanceof Error ? e.message : 'unreachable');
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  /* -- the full read: on mount, on demand, and rarely ----------------------
     TWO READS ON MOUNT, and the first one is the point. The collect behind
     this route shells out to ccusage twice and to claude-monitor (measured at
     10.6s and 24.2s), and a collect that overruns the 60s wait is answered
     from the OLD cache (routes/tokens.js).

     The daemon almost always has an answer already — the boot screen's own read
     warms it, and that one comes back in 20ms. So take that first and paint it,
     then wait for the real collect behind it. The second call joins the very
     refresh the first one kicked off; it is not a second collect. */
  useEffect(() => {
    alive.current = true;
    void load(false, 1200).then(() => {
      if (alive.current) void load();
    });
    const id = setInterval(() => void load(), FULL_POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(id);
    };
  }, [load]);

  /* -- the live delta: every 30s, folded onto whatever the full read left --
     It only runs once a full payload exists, because a delta has nothing to
     merge onto — and it never sets `err`, since a missed poll on a live
     instrument is a skipped tick, not a broken page. */
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (!payload) return;
      setSweeping(true);
      window.setTimeout(() => !stop && setSweeping(false), SWEEP_MS);
      try {
        const live = await getTokensLive(meter);
        if (stop) return;
        setPayload((prev) => {
          if (!prev) return prev;
          if (meter === 'claude') {
            const merged = mergeLive(prev, live);
            if (merged.providers?.claude) {
              merged.providers = {
                ...merged.providers,
                claude: mergeLive(merged.providers.claude, live),
              };
            }
            return merged;
          }
          const curProv = prev.providers?.[meter];
          if (!curProv) return prev;
          return {
            ...prev,
            providers: {
              ...prev.providers,
              [meter]: mergeLive(curProv, live),
            },
          };
        });
        setLiveAt(Date.now());
      } catch {
        /* a dropped tick is not a broken page */
      }
    };
    const id = setInterval(() => void tick(), LIVE_POLL_MS);
    return () => {
      stop = true;
      clearInterval(id);
    };
    // Re-armed when the first full payload lands or provider switches.
  }, [Boolean(payload), provider]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = useMemo<TokensPayload | null>(() => {
    if (!payload) return null;
    if (meter === 'claude') return payload;
    return payload.providers?.[meter] ?? payload;
  }, [payload, meter]);

  /**
   * The three meters, summed. Tokens add up; DOLLARS DO NOT, so they are kept in
   * two totals rather than one. Grok reports actual billed USD from its own
   * `usage.json`; Claude and Gemini run on flat subscriptions, and their cost is
   * this page pricing tokens against a published rate card — a counterfactual,
   * not a bill. Which is which is read from each payload's own `estimates[]`
   * rather than hardcoded here, so the honesty metadata stays the one source.
   */
  const combined = useMemo(() => {
    if (!payload) return null;
    const rows = METERS.map((id) => {
      const p = id === 'claude' ? payload : payload.providers?.[id];
      const t = p?.allTime?.totals ?? null;
      const estimated = (p?.estimates ?? []).some(
        (e) => e.startsWith('totals.cost') || e.startsWith('allTime.cost'),
      );
      const est = p?.allTime?.estimatedCacheWrites;
      return {
        id,
        present: Boolean(p?.ready),
        inputTokens: t?.inputTokens ?? null,
        outputTokens: t?.outputTokens ?? null,
        cacheReadTokens: t?.cacheReadTokens ?? null,
        /* Antigravity logs no cache write, so Gemini's figure is the estimate — tokens
           already inside its input, shown with ≈ and never summed into anything. */
        cacheWriteTokens: est ? est.tokens : t?.cacheCreationTokens || null,
        cacheWriteEstimated: Boolean(est),
        totalTokens: t?.totalTokens ?? p?.totals?.totalTokens ?? null,
        /* All-time dollars beside all-time tokens, so both figures cover the same span. */
        costUsd: p?.allTime?.cost?.total5mUsd ?? p?.totals?.costUsd ?? null,
        estimated,
      };
    });
    /* null stays null until a reading contributes, so an absent meter reads as
       DASH rather than as a confident zero. */
    const sum = (pick: (r: (typeof rows)[number]) => number | null) =>
      rows.reduce<number | null>((acc, r) => {
        const v = pick(r);
        return v == null ? acc : (acc ?? 0) + v;
      }, null);
    return {
      rows,
      inputTokens: sum((r) => r.inputTokens),
      outputTokens: sum((r) => r.outputTokens),
      cacheReadTokens: sum((r) => r.cacheReadTokens),
      totalTokens: sum((r) => r.totalTokens),
      billedUsd: sum((r) => (r.estimated ? null : r.costUsd)),
      shadowUsd: sum((r) => (r.estimated ? r.costUsd : null)),
    };
  }, [payload]);

  const q = view?.quota;
  const burn = view?.burn;
  /* HOW FAR BEHIND THE ALL-TIME LEDGER IS.
     `~/.claude/stats-cache.json` is recomputed by the CLI only when /stats is
     opened, so the daemon keeps its own per-day ledger and folds every day
     after that baseline in; `coveredThrough` is the last day EITHER half
     reaches, and the gap is measured from it in calendar days. */
  const coveredThrough = view?.allTime?.coveredThrough ?? view?.allTime?.baseline?.through ?? null;
  const ledgerDays = coveredThrough ? daysBehind(coveredThrough) : null;
  const capture = q?.capture;
  const installJson = capture ? JSON.stringify(capture.install.settings, null, 2) : '';
  /** Official via the oauth meter — the same endpoint /usage reads. */
  const metered = q?.fiveHour.source === 'oauth' || q?.sevenDay.source === 'oauth';
  /** The rows the two big bars do not already show — the per-model meters. */
  const scopedLimits = (q?.limits ?? []).filter((l) => l.kind !== 'session' && l.kind !== 'weekly_all');

  const blockSpend = usd(burn?.block?.costUsd ?? null);
  const perHour = usd(burn?.costPerHour ?? null);
  const perMin = compactNumber(burn?.tokensPerMinute ?? null);
  const windowEnds =
    burn?.block?.remainingMinutes != null ? `${Math.round(burn.block.remainingMinutes)}m` : DASH;
  const outIn =
    burn?.forecast?.minutesRemaining != null
      ? `${Math.round(burn.forecast.minutesRemaining)}m`
      : DASH;

  return (
    <div className="page page--flow">
      <SectionHead
        numeral="V"
        title="Tokens"
        meta={
          view?.generatedAt ? (
            <span>
              <span className="num">{view.daily.length}</span>
              <span className="faint"> daily · </span>
              <span className="num">{view.projects.length}</span>
              <span className="faint"> projects · read </span>
              <span className="mono">{relativeTime(view.generatedAt)}</span>
            </span>
          ) : (
            <span className="faint">{busy ? 'reading the tools…' : 'no reading yet'}</span>
          )
        }
      />

      <div className="ig">
        {/* -- all three meters, summed --------------------------------- */}
        {provider === 'all' && combined ? (
          <Panel span={12} label="All providers — tokens summed, dollars kept apart">
            <div className="psum">
              <div className="psum__totals">
                <div className="psum__t">
                  <span className="eyebrow eyebrow--dim">billed · measured</span>
                  <span className="num psum__big">{usd(combined.billedUsd)}</span>
                  <span className="faint">vendor-reported actual spend</span>
                </div>
                <div className="psum__t">
                  <span className="eyebrow eyebrow--gold">shadow · estimated</span>
                  <span className="mono psum__big">{usd(combined.shadowUsd)}</span>
                  <span className="faint">what the subscription work would cost at API rates</span>
                </div>
                <div className="psum__t">
                  <span className="eyebrow eyebrow--dim">tokens · measured</span>
                  <span className="num psum__big">{compactNumber(combined.totalTokens)}</span>
                  <span className="faint">
                    in <span className="num">{compactNumber(combined.inputTokens)}</span> · out{' '}
                    <span className="num">{compactNumber(combined.outputTokens)}</span> · cached{' '}
                    <span className="num">{compactNumber(combined.cacheReadTokens)}</span>
                  </span>
                </div>
              </div>

              <div className="psum__grid">
                {combined.rows.map((r) => (
                  <div className="psum__card" key={r.id}>
                    <ProviderMark id={r.id} />
                    <span className="eyebrow eyebrow--phos">{PROVIDER_WHO[r.id]}</span>
                    {r.present ? (
                      <>
                        <span className="mono">
                          total <span className="num">{compactNumber(r.totalTokens)}</span>
                        </span>
                        <span className="mono">
                          in <span className="num">{compactNumber(r.inputTokens)}</span> · out{' '}
                          <span className="num">{compactNumber(r.outputTokens)}</span>
                        </span>
                        <span className="mono">
                          {/* xAI counts cached reads inside input (its total is in + out);
                              Anthropic and Antigravity report them as a bucket of their own. */}
                          {r.totalTokens != null &&
                          r.totalTokens < (r.inputTokens ?? 0) + (r.outputTokens ?? 0) + (r.cacheReadTokens ?? 0)
                            ? 'cache read, in input '
                            : 'cache read '}
                          <span className="num">{compactNumber(r.cacheReadTokens)}</span>
                        </span>
                        {r.cacheWriteTokens ? (
                          <span className="mono">
                            {r.cacheWriteEstimated ? 'written, in input ' : 'cache written '}
                            <span className="num">
                              {r.cacheWriteEstimated ? '≈' : ''}
                              {compactNumber(r.cacheWriteTokens)}
                            </span>
                          </span>
                        ) : null}
                        <span className="mono">
                          {r.estimated ? 'shadow ' : 'billed '}
                          <span className={r.estimated ? 'mono' : 'num'}>{usd(r.costUsd)}</span>
                        </span>
                      </>
                    ) : (
                      <span className="faint">no reading</span>
                    )}
                  </div>
                ))}
              </div>

              <span className="faint">
                Tokens add up across providers; dollars do not. Grok reports actual billed USD
                from its own usage records, while Claude and Gemini run on flat subscriptions and
                their cost here is this page pricing tokens against a published rate card — a
                counterfactual, not a bill. The two totals are kept apart for that reason. Every
                card is all time, tokens and dollars alike.
              </span>
            </div>
          </Panel>
        ) : null}

        {/* -- the two windows ------------------------------------------- */}
        {/* The page's one gold eyebrow goes on the measured quota. */}
        <Panel
          span={8}
          label="Rate limits"
          emphasis
          right={
            <span className="dispatch__row">
              <select
                className="ctl ctl--select"
                aria-label="Token meter provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value as ProviderId)}
              >
                <option value="all">all</option>
                <option value="claude">claude</option>
                <option value="gemini">gemini</option>
                <option value="grok">grok</option>
              </select>
              <span className="eyebrow eyebrow--dim">
                {metered
                  ? 'official · the /usage meter'
                  : q?.official
                    ? 'statusline · official'
                    : meter === 'claude'
                      ? 'estimates only'
                      : 'no upstream quota endpoint'}
                {q?.plan ? ` · plan ${q.plan}` : ''}
                {/* The meter runs on its own clock (every poll, 20s TTL); this
                    is the moment the number on the bars was read. */}
                {q?.meterAt ? ` · read ${relativeTime(q.meterAt)}` : ''}
              </span>
              <button className="ctl" onClick={() => void load(true)} disabled={busy}>
                {busy ? 'reading…' : 'Refresh'}
              </button>
            </span>
          }
        >
          {q ? (
            <div className="quota">
              <QuotaBar
                label="Five hour"
                window={q.fiveHour}
                hint={
                  meter !== 'claude'
                    ? 'subscription window is not exposed locally by this harness'
                    : q.fiveHour.source === 'oauth'
                      ? 'measured by Anthropic — the same number /usage prints'
                      : 'derived from the local transcripts, not from a quota Anthropic reported'
                }
              />
              <QuotaBar
                label="Seven day"
                window={q.sevenDay}
                hint={
                  meter !== 'claude'
                    ? 'subscription window is not exposed locally by this harness'
                    : q.sevenDay.source === 'oauth'
                      ? 'measured by Anthropic — the same number /usage prints'
                      : 'the weekly window is only ever reported, never derivable'
                }
              />
              {/* The per-model weekly meters. Only the oauth endpoint reports
                  these. */}
              {scopedLimits.length ? (
                <div className="limitrows">
                  {scopedLimits.map((l) => (
                    <div
                      className={l.severity === 'normal' ? 'limitrow' : 'limitrow limitrow--warn'}
                      key={`${l.kind}-${l.model ?? 'x'}`}
                    >
                      <span className="limitrow__label">{l.label}</span>
                      <div className="qbar__track limitrow__track">
                        <div
                          className={l.severity === 'normal' ? 'qbar__fill' : 'qbar__fill qbar__fill--warn'}
                          style={{ width: `${Math.max(0, Math.min(100, l.percent))}%` }}
                        />
                      </div>
                      <span className="limitrow__pct">
                        <Ticker value={percent(l.percent)} />
                        <span className="faint">%</span>
                      </span>
                      <span className="limitrow__reset faint">
                        {l.resetsAtEpoch !== null ? `resets in ${until(l.resetsAtEpoch)}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="stub">{err ? `Could not read the quota: ${err}` : 'Reading…'}</p>
          )}
        </Panel>

        {/* -- capture + sources ----------------------------------------- */}
        <Panel span={4} label="Capture · sources">
          <div className="sources">
            {(view?.tools ?? []).map((t, i) => (
              <div className="toolrow" key={`${t.name}-${i}`}>
                <span className="toolrow__name">{t.name}</span>
                <span className="toolrow__via" title={t.argv?.join(' ')}>
                  {t.call} <span className="faint">· {t.via}</span>
                </span>
                <span className="toolrow__ms">{t.available && !t.error ? `${t.ms}ms` : t.via === 'skipped' ? 'skipped' : DASH}</span>
                {/* A tool deliberately not run (claude-monitor while the meter
                    answers) is idle, not broken: a dim pip, never the gold one. */}
                <span
                  className={t.available && !t.error ? 'pip' : t.via === 'skipped' ? 'pip pip--idle' : 'pip pip--warn'}
                  title={t.error ?? 'ok'}
                />
              </div>
            ))}
            {view && !view.tools.length ? (
              <p className="stub">Reading…</p>
            ) : null}
          </div>

          {meter === 'claude' && metered ? (
            <>
              <hr className="hr" />
              <p className="faint tokens__note">
                The meter reads <span className="dim">api.anthropic.com/api/oauth/usage</span> with
                the credential Claude Code already holds — the same endpoint{' '}
                <span className="mono">/usage</span> prints from. No statusline capture needed
                {q?.tier ? (
                  <>
                    {' '}
                    · tier <span className="dim">{q.tier}</span>
                  </>
                ) : null}
                .
              </p>
            </>
          ) : meter === 'claude' && capture && !capture.installed ? (
            <>
              <hr className="hr" />
              <p className="warn">
                <strong>The bars above are estimates.</strong> The oauth meter did not answer and
                there is no statusline capture — {capture.install.why}. Add this to{' '}
                <span className="dim">{capture.install.file}</span> as a fallback:
              </p>
              <pre className="snippet">{installJson}</pre>
            </>
          ) : meter === 'claude' && capture?.installed ? (
            <>
              <hr className="hr" />
              <p className="faint tokens__note">
                Statusline capture last wrote{' '}
                <span className="mono">{relativeTime(capture.capturedAt)}</span>
                <span className="dim"> · {capture.path}</span>
              </p>
            </>
          ) : meter === 'gemini' ? (
            <>
              <hr className="hr" />
              <p className="faint tokens__note">
                Counted from every billed call in{' '}
                <span className="dim">
                  ~/.gemini/antigravity{'{'},-cli{'}'}/<wbr />brain/*/<wbr />.system_generated/<wbr />logs/<wbr />transcript.jsonl
                </span>{' '}
                — each answer, and each CHECKPOINT that compacts a long conversation — and folded into
                Psyche&apos;s monotonic ledger (<span className="dim">.psyche/gemini-usage-ledger.json</span>)
                so pruning a brain directory never reduces all-time totals.
              </p>
            </>
          ) : meter === 'grok' ? (
            <>
              <hr className="hr" />
              <p className="faint tokens__note">
                Counted from <span className="dim">~/.grok/sessions/*/*/usage.json</span>. Dollars come
                directly from xAI&apos;s billed <span className="mono">costUsdTicks</span> (10¹⁰ ticks/USD).
              </p>
            </>
          ) : null}
        </Panel>

        {/* -- all time: this machine's own ledger ------------------------ */}
        {view?.allTime ? (
          <Panel
            span={12}
            label="All time — this machine's own ledger"
            right={
              <span className="eyebrow eyebrow--dim">
                since {view.allTime.firstSessionDate?.slice(0, 10) ?? DASH}
                {view.allTime.baseline ? (
                  <> · {meter === 'claude' ? "Claude Code's own count" : view.allTime.baseline.source} through {view.allTime.baseline.through ?? DASH}</>
                ) : null}
                {view.allTime.extended ? (
                  <>
                    {' '}· +{view.allTime.extended.days} day{view.allTime.extended.days === 1 ? '' : 's'} from this
                    machine's own ledger, through {view.allTime.extended.through}
                  </>
                ) : null}
                {ledgerDays !== null && ledgerDays >= 1 ? (
                  <span className="qbar__tag"> {ledgerDays}d behind</span>
                ) : null}
              </span>
            }
          >
            <div className="alltime">
              <div className="alltime__metrics">
                <div className="metric metric--lg">
                  <span className="metric__k">Total tokens</span>
                  <span className="metric__v metric__v--gold">
                    {compactNumber(view.allTime.totals.totalTokens)}
                  </span>
                </div>
                <div className="metric metric--lg">
                  <span className="metric__k">{meter === 'grok' ? 'Billed USD' : 'At API list rates'}</span>
                  <span className="metric__v metric__v--gold">
                    {meter === 'grok' ? '' : '≈'}
                    {usd(view.allTime.cost.total5mUsd)}
                  </span>
                </div>
                <div className="metric">
                  <span className="metric__k">Output</span>
                  <span className="metric__v">{compactNumber(view.allTime.totals.outputTokens)}</span>
                </div>
                <div className="metric">
                  <span className="metric__k">Input</span>
                  <span className="metric__v">{compactNumber(view.allTime.totals.inputTokens)}</span>
                </div>
                <div className="metric">
                  <span className="metric__k">Cache read</span>
                  <span className="metric__v">
                    {compactNumber(view.allTime.totals.cacheReadTokens)}
                  </span>
                </div>
                <div className="metric">
                  {/* Gemini's write is an estimate of tokens INSIDE input, never a fourth
                      bucket beside it — the label says so, because Claude's is a bucket. */}
                  <span className="metric__k">
                    {view.allTime.estimatedCacheWrites ? 'Written · in input' : 'Cache written'}
                  </span>
                  <span className="metric__v">
                    {view.allTime.estimatedCacheWrites
                      ? `≈${compactNumber(view.allTime.estimatedCacheWrites.tokens)}`
                      : compactNumber(view.allTime.totals.cacheCreationTokens)}
                  </span>
                </div>
                {view.allTime.cost.cacheSavingsUsd != null ? (
                  <>
                    <div className="metric">
                      <span className="metric__k">Cache hit</span>
                      <span className="metric__v">
                        {Math.round(
                          (view.allTime.totals.cacheReadTokens /
                            Math.max(1, view.allTime.totals.cacheReadTokens + view.allTime.totals.inputTokens)) *
                            100,
                        )}
                        %
                      </span>
                    </div>
                    <div className="metric">
                      <span className="metric__k">Saved by cache</span>
                      <span className="metric__v">≈{usd(view.allTime.cost.cacheSavingsUsd)}</span>
                    </div>
                  </>
                ) : null}
                <div className="metric">
                  <span className="metric__k">Sessions</span>
                  <span className="metric__v">{view.allTime.totalSessions ?? DASH}</span>
                </div>
                <div className="metric">
                  <span className="metric__k">Messages</span>
                  <span className="metric__v">{compactNumber(view.allTime.totalMessages)}</span>
                </div>
              </div>

              <div className="alltime__models">
                {view.allTime.models.map((m) => {
                  const max = view.allTime?.models[0]?.totalTokens || 1;
                  return (
                    <div className="alltime__row" key={m.model}>
                      <span className="alltime__model">{m.model}</span>
                      <span className="alltime__bar" aria-hidden="true">
                        <span style={{ width: `${Math.max(1, Math.round((m.totalTokens / max) * 100))}%` }} />
                      </span>
                      <span className="alltime__n">{compactNumber(m.totalTokens)}</span>
                      <span className="alltime__cost">{m.costUsd === null ? DASH : usd(m.costUsd)}</span>
                      <span className="alltime__split faint">
                        {compactNumber(m.outputTokens)} out · {compactNumber(m.inputTokens)} in ·{' '}
                        {compactNumber(m.cacheReadTokens)} cache read
                      </span>
                    </div>
                  );
                })}
              </div>

              {meter === 'claude' ? (
                <>
                  <p className="faint tokens__note">
                    Two counters, joined at a date. Claude Code's own ledger is the baseline — a
                    measurement, not a transcript estimate, starting at the first session on this
                    machine — but the CLI recomputes it only when <span className="mono">/stats</span> is
                    opened. Every day after its date comes from Psyche's own per-day ledger, folded in
                    from each history read and kept on disk, so a day never falls out when its transcript
                    is retired. Cache reads dominate every total; that is how agentic context works, and
                    the split is shown so the headline number cannot mislead.
                  </p>
                  <p className="faint tokens__note">
                    The cost is a thought experiment, not a bill — the subscription is flat. Priced at
                    Anthropic list rates (rate card {view.allTime.cost.rateCardDate}): output{' '}
                    <span className="num">{usd(view.allTime.cost.outputUsd)}</span> · cache reads at
                    0.1× <span className="num">{usd(view.allTime.cost.cacheReadUsd)}</span> · cache
                    writes at the 5-minute rate (1.25×){' '}
                    <span className="num">{usd(view.allTime.cost.cacheWrite5mUsd)}</span> · input{' '}
                    <span className="num">{usd(view.allTime.cost.inputUsd)}</span>. The ledger does
                    not record cache-write TTLs; priced at the 1-hour rate instead, the total would be{' '}
                    <span className="num">{usd(view.allTime.cost.total1hUsd)}</span>.
                    {view.allTime.cost.unpriced.length ? (
                      <> Not in the rate card, excluded: {view.allTime.cost.unpriced.join(', ')}.</>
                    ) : null}
                  </p>
                </>
              ) : meter === 'gemini' ? (
                <p className="faint tokens__note">
                  The cost is a thought experiment, not a bill — the subscription is flat. Priced at
                  Google&apos;s list rates ({view.allTime.cost.rateCardDate}), whose output price includes
                  thinking: output <span className="num">{usd(view.allTime.cost.outputUsd)}</span> · cache
                  reads at the cached rate <span className="num">{usd(view.allTime.cost.cacheReadUsd)}</span> ·
                  input <span className="num">{usd(view.allTime.cost.inputUsd)}</span> · cache writes{' '}
                  <span className="num">{usd(view.allTime.cost.cacheWrite5mUsd)}</span>. Gemini 4 caches
                  implicitly and charges nothing extra to write: the{' '}
                  {view.allTime.estimatedCacheWrites ? (
                    <>≈<span className="num">{compactNumber(view.allTime.estimatedCacheWrites.tokens)}</span> </>
                  ) : null}
                  tokens that went into the cache (estimated from the cached prefix growing between calls)
                  were billed once, as input. Claude turns served inside Antigravity are priced at
                  Anthropic&apos;s rates, and only they owe a write premium on their share. Caching saved{' '}
                  ≈<span className="num">{usd(view.allTime.cost.cacheSavingsUsd ?? null)}</span> against paying
                  for every cached read as fresh input. Not in these logs, so not priced: 3.8 Flash&apos;s
                  explicit-cache storage ($0.50/M per hour) and any Priority or Flex routing.
                  {view.allTime.cost.unpriced.length ? (
                    <> Not in the rate card, excluded: {view.allTime.cost.unpriced.join(', ')}.</>
                  ) : null}
                </p>
              ) : (
                <p className="faint tokens__note">
                  Rate card: <span className="mono">{view.allTime.cost.rateCardDate}</span>.
                  {view.allTime.cost.unpriced.length ? (
                    <> Unpriced models excluded from USD totals: {view.allTime.cost.unpriced.join(', ')}.</>
                  ) : null}
                </p>
              )}
            </div>
          </Panel>
        ) : null}

        {/* -- the burn: the one live instrument on the page -------------- */}
        <Panel
          span={8}
          label="Burn rate"
          live
          right={
            <span className="eyebrow eyebrow--dim">
              {liveAt ? `live · ${LIVE_POLL_MS / 1000}s` : burn?.source ? burn.source : 'no reading'}
              {burn?.source && liveAt ? ` · ${burn.source}` : ''}
            </span>
          }
        >
          <BurnTrace daily={view?.daily ?? []} sweeping={sweeping} />
          <p className="faint tokens__note">
            The trace is daily totals over the last{' '}
            <span className="num">{view?.totals.chartDays ?? view?.daily.length ?? 30}</span>{' '}
            days of the on-disk record. Burn rate is a rate of change of that same local record —
            nobody upstream reported it.
          </p>
        </Panel>

        {/* -- the readout ------------------------------------------------ */}
        <Panel
          span={4}
          label="Burn readout"
          live
          right={
            <span className="eyebrow eyebrow--dim">
              {liveAt ? relativeTime(new Date(liveAt).toISOString()) : 'waiting'}
            </span>
          }
        >
          <div className="readout">
            <div className="metric metric--lg">
              <span className="metric__k">Tokens / min</span>
              <span className={perMin === DASH ? 'metric__v metric__v--none' : 'metric__v'}>
                <Ticker value={perMin} />
              </span>
              <Spark daily={view?.daily ?? []} />
            </div>
            <div className="metric">
              <span className="metric__k">Cost / hour</span>
              <span className={perHour === DASH ? 'metric__v metric__v--none' : 'metric__v metric__v--gold'}>
                <Ticker value={perHour} />
              </span>
            </div>
            <div className="metric">
              <span className="metric__k">Block spend</span>
              <span className={blockSpend === DASH ? 'metric__v metric__v--none' : 'metric__v metric__v--gold'}>
                <Ticker value={blockSpend} />
                {burn?.block?.projectedCostUsd != null ? (
                  <small>→ {usd(burn.block.projectedCostUsd)} projected</small>
                ) : null}
              </span>
            </div>
            <div className="metric">
              <span className="metric__k">Window ends</span>
              <span className={windowEnds === DASH ? 'metric__v metric__v--none' : 'metric__v'}>
                <Ticker value={windowEnds} />
              </span>
            </div>
            <div className="metric">
              <span className="metric__k">At this pace, out in</span>
              <span className={outIn === DASH ? 'metric__v metric__v--none' : 'metric__v'}>
                <Ticker value={outIn} />
              </span>
              {/* Where the pace comes from — the meter's own movement, or a
                  monitor's model of the plan. Null until the meter has moved. */}
              {burn?.forecast?.basis ? (
                <span className="readout__basis">{burn.forecast.basis}</span>
              ) : burn && !burn.forecast && metered ? (
                <span className="readout__basis">waiting for the meter to move</span>
              ) : null}
            </div>
          </div>
        </Panel>

        {/* -- per project ---------------------------------------------- */}
        <Panel
          span={8}
          label="Per project"
          bodyless
          right={
            <span className="eyebrow eyebrow--dim">
              {view ? `${view.totals.sessions} sessions · ${view.totals.days} days` : ''}
            </span>
          }
        >
          {view && view.projects.length ? (
            <div className="ptable" role="table">
              <div className="ptable__head" role="row">
                <span className="ptable__c">Project</span>
                <span className="ptable__c ptable__n ptable__c--sessions">Sess</span>
                <span className="ptable__c ptable__n">Tokens</span>
                <span className="ptable__c ptable__cost">Cost</span>
                <span className="ptable__c ptable__n ptable__c--last">Last</span>
                <span className="ptable__c ptable__act" />
              </div>
              {view.projects.map((p) => (
                <div className="ptable__row" role="row" key={`${p.project}-${p.path}`}>
                  <span className="ptable__c" title={p.path}>
                    <span className="ptable__name">{p.project}</span>{' '}
                    <span className="ptable__path">{p.known ? '' : p.path}</span>
                  </span>
                  <span className="ptable__c ptable__n ptable__c--sessions">{p.sessions}</span>
                  <span className="ptable__c ptable__n">{compactNumber(p.totalTokens)}</span>
                  <span className="ptable__c ptable__cost">{usd(p.costUsd)}</span>
                  <span className="ptable__c ptable__n ptable__c--last">
                    {relativeTime(p.lastActivity)}
                  </span>
                  <span className="ptable__c ptable__act">
                    {p.noteUri ? (
                      <a className="link" href={p.noteUri} title={p.notePath ?? undefined}>
                        note ↗
                      </a>
                    ) : (
                      <span className="faint">{DASH}</span>
                    )}
                  </span>
                </div>
              ))}
              <div className="ptable__foot">
                grouped by the directory that holds each session file —{' '}
                {meter === 'claude' ? 'ccusage totals the session' : `${meter} local ledger`},
                Psyche names the project
                {view.totals.unattributedSessions
                  ? ` · ${view.totals.unattributedSessions} unattributed`
                  : ''}
              </div>
            </div>
          ) : (
            <div className="panel__body">
              <p className="stub">
                {err
                  ? `Could not read history: ${err}`
                  : view
                    ? `${meter} returned no sessions in the window.`
                    : 'Reading…'}
              </p>
            </div>
          )}
        </Panel>

        {/* -- effort + the label ledger --------------------------------- */}
        <Panel span={4} label={view?.effort.title ?? 'Effort is the real cost dial'}>
          <div className="effort">
            <div className="effort__dial">
              {(view?.effort.levels ?? ['low', 'medium', 'high', 'xhigh', 'max']).map((l) => (
                <span className="effort__step" key={l}>
                  <b>{l}</b>
                </span>
              ))}
            </div>
            <p className="tokens__note">
              {view?.effort.body ??
                'Reasoning effort decides how many thinking tokens a turn spends before it answers.'}
            </p>
            <pre className="snippet">{view?.effort.flag ?? 'claude --effort <level>'}</pre>
          </div>

          <hr className="hr" />
          <span className="eyebrow">Estimated, not measured</span>
          <div className="ledger tokens__ledger">
            {view?.estimates.length ? (
              view.estimates.map((e) => (
                <span className="ledger__item" key={e}>
                  {e}
                </span>
              ))
            ) : (
              <span className="faint">nothing on this page is inferred</span>
            )}
          </div>

          <hr className="hr" />
          <dl className="kv">
            <dt>daemon</dt>
            <dd>
              {health ? <span className="emissive">linked</span> : <span className="dim">waiting</span>}
            </dd>
            <dt>on disk since</dt>
            <dd className="mono">{view?.totals.since ?? DASH}</dd>
            <dt>not a source</dt>
            <dd>OTel — it does not expose quota</dd>
          </dl>
        </Panel>

        {view?.warnings.length ? (
          <Panel span={12} label="Notes">
            {view.warnings.map((w) => (
              <p className="warn" key={w}>
                {w}
              </p>
            ))}
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
