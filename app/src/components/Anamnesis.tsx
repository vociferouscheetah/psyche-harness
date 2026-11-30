/**
 * ANAMNESIS — the re-entry brief.
 *
 * The screen that tells you what happened while you were away and where to
 * pick up. It shares the boot screen's black field, accent bloom and
 * left-anchored margin, because it is the second thing the app says on a cold
 * start and should look like the same machine talking.
 *
 * THE SIGNATURE is the away rail: one lit hairline running from NOW at the top
 * to the moment you left at the bottom, with every session, drop, run and
 * commit ticked onto it in order. The component is about an interval, so the
 * interval is what orders it — not the category, and not a row of dashboard
 * tiles. Everything else on the screen is deliberately quiet.
 *
 * WHEN IT APPEARS. After the boot sequence, and only when the away window
 * exceeds 18 hours. Under that, the brief is still reachable from the header
 * affordance, on purpose: it should be something you can ask for, not only
 * something that happens to you.
 *
 * HOW IT LEAVES. Immediately, on any key or any click. It never traps focus, it
 * never asks a question, and it never blocks longer than one reading. The one
 * deliberate exception to "any key" is the keys that operate it — Tab, Enter,
 * Space and the arrows — because a brief whose deep links cannot be reached by
 * keyboard is not dismissible-and-usable, it is only dismissible.
 *
 * `anamnesis.css` declares no raw hex; every colour in it is a `theme.css` token.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { relativeTime } from '../lib/format';
import './anamnesis.css';

/* ------------------------------------------------------------- the wire -- */

export interface AwayWindow {
  since: string | null;
  until: string | null;
  ms: number;
  hours: number;
  days: number;
  requested: string | null;
  defaulted: boolean;
  skewed: boolean;
  clamped: boolean;
}

export interface StreamEntry {
  at: string | null;
  atEpoch: number;
  kind: 'session' | 'inbox' | 'run' | 'vault';
  title: string;
  detail: string | null;
  sub: string | null;
  id: string;
  project?: string | null;
  cwd?: string | null;
  approximate: boolean;
}

export interface ProjectCard {
  label: string;
  project: string;
  cwd: string;
  knownProject: string | null;
  sessions: number;
  archived: number;
  lastActivity: string | null;
  last: {
    id: string;
    title: string;
    lastActivity: string | null;
    status: string;
    kind: string;
    notePath: string;
    noteUri: string | null;
  } | null;
}

export interface AnamnesisPayload {
  ok: boolean;
  error?: string;
  generatedAt: string | null;
  window: AwayWindow;
  sessions: {
    count: number;
    live: number;
    fromIndex: number;
    bridged: boolean;
    indexConsulted: boolean;
    indexReason: string | null;
    byProject: { label: string; cwd: string; count: number }[];
    notable: { id: string; title: string; label: string; lastActivity: string | null }[];
  };
  inbox: { present: boolean; count: number; pending: number; items: { name: string; title: string; kind: string; at: string | null }[] };
  pending: { doctrine: number; unverified: number; inbox: number; total: number; note: string };
  projects: ProjectCard[];
  queue: { present: boolean; count: number; note: string | null };
  deltas: { method: string; added: number; changed: number; sessionNotes: number; commitCount: number; error: string | null };
  stream: StreamEntry[];
  warnings: string[];
}

/* ------------------------------------------------------ away  tracking -- */

const SEEN_KEY = 'psyche.anamnesis.lastSeen';
const HEARTBEAT_MS = 30_000;

/** A night away or longer opens the brief by itself. Under this, nothing interrupts. */
export const AWAY_THRESHOLD_MS = 18 * 60 * 60 * 1000;

/** The event the header affordance fires. One channel, no context, no props. */
const OPEN_EVENT = 'psyche:anamnesis-open';

/** Ask for the brief from anywhere. The overlay is listening. */
export function openAwayBrief() {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

interface Arrival {
  lastSeen: string | null;
  awayMs: number | null;
}

/**
 * The arrival reading, taken ONCE per page load at module scope.
 *
 * It has to be once: the heartbeat below overwrites `lastSeen` within a second
 * of mounting, so anything that re-reads it later reads its own footprint and
 * concludes you were never away. StrictMode mounts effects twice in dev, which
 * would do exactly that — hence a module-level latch rather than a ref.
 */
let arrival: Arrival | null = null;
function readArrival(): Arrival {
  if (arrival) return arrival;
  let lastSeen: string | null = null;
  let awayMs: number | null = null;
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const t = raw ? Date.parse(raw) : NaN;
    if (Number.isFinite(t)) {
      lastSeen = raw;
      awayMs = Math.max(0, Date.now() - t);
    }
  } catch {
    /* private mode, or storage disabled. A first visit, then. */
  }
  arrival = { lastSeen, awayMs };
  return arrival;
}

function beat() {
  try {
    localStorage.setItem(SEEN_KEY, new Date().toISOString());
  } catch {
    /* nothing to do, and nothing worth saying */
  }
}

/* ------------------------------------------------------------ the copy -- */

/** "2 d 7 h" / "19 h" / "44 m", as numeral + unit pairs. */
function awaySpan(ms: number): { n: string; u: string }[] {
  const m = Math.floor(ms / 60_000);
  if (m < 60) return [{ n: String(Math.max(1, m)), u: 'm' }];
  const h = Math.floor(m / 60);
  if (h < 24) return [{ n: String(h), u: 'h' }];
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return rest ? [{ n: String(d), u: 'd' }, { n: String(rest), u: 'h' }] : [{ n: String(d), u: 'd' }];
}

const stamp = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—';

const KIND_LABEL: Record<StreamEntry['kind'], string> = {
  session: 'session',
  inbox: 'inbox',
  run: 'run',
  vault: 'vault',
};

/* --------------------------------------------------------- affordance --- */

/**
 * The header affordance: always there, so the brief can be opened at any time,
 * not only after a long absence. It carries no state of its own beyond the
 * arrival reading, so mounting it costs nothing.
 */
export function AnamnesisAffordance() {
  const away = readArrival().awayMs;
  const span = away && away > 60_000 ? awaySpan(away) : null;
  return (
    <button
      className="btn thr-affordance"
      onClick={openAwayBrief}
      title="What happened while you were away"
    >
      Away brief
      {span ? (
        <span className="thr-affordance__span">
          {span.map((p) => (
            <span key={p.u}>
              <span className="thr-affordance__n">{p.n}</span>
              {p.u}
            </span>
          ))}
        </span>
      ) : null}
    </button>
  );
}

/* -------------------------------------------------------------- pieces -- */

function Card({
  eyebrow,
  title,
  meta,
  live = false,
  children,
  className = '',
}: {
  eyebrow: string;
  title: string;
  meta?: React.ReactNode;
  live?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`thr__card${live ? ' thr__card--live' : ''} ${className}`.trim()}>
      <header className="thr__cardhead">
        <span className="eyebrow">{eyebrow}</span>
        <h2 className="thr__cardtitle">{title}</h2>
        {meta ? <span className="thr__cardmeta">{meta}</span> : null}
      </header>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="thr__empty">{children}</p>;
}

/* ------------------------------------------------------------ overlay --- */

/**
 * The overlay. `armed` gates only the automatic appearance; App passes the boot
 * sequence's completion, so the brief never draws underneath the boot screen.
 */
export default function Anamnesis({ armed = true }: { armed?: boolean }) {
  const navigate = useNavigate();
  const { lastSeen, awayMs } = readArrival();

  const [open, setOpen] = useState(false);
  const [data, setData] = useState<AnamnesisPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const autoFired = useRef(false);

  /* The heartbeat. It starts only after the arrival reading has been latched,
     which readArrival() guarantees by construction. */
  useEffect(() => {
    readArrival();
    beat();
    const id = window.setInterval(beat, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') beat();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', beat);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', beat);
      beat();
    };
  }, []);

  /* Automatic appearance: once per page load, after boot, over the threshold. */
  useEffect(() => {
    if (!armed || autoFired.current) return;
    if (awayMs != null && awayMs >= AWAY_THRESHOLD_MS) {
      autoFired.current = true;
      setOpen(true);
    }
  }, [armed, awayMs]);

  /* The header affordance, and anything else that asks. */
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  /* The read. One fetch per opening; the server caches for 15s behind it. */
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    const qs = lastSeen ? `?since=${encodeURIComponent(lastSeen)}` : '';
    fetch(`/api/anamnesis${qs}`, { signal: ctrl.signal, headers: { accept: 'application/json' } })
      .then((r) => r.json())
      .then((payload: AnamnesisPayload) => {
        if (payload.ok) setData(payload);
        else setError(payload.error ?? 'the brief could not be built');
      })
      .catch((e: unknown) => {
        if ((e as Error)?.name !== 'AbortError') setError(e instanceof Error ? e.message : 'unreachable');
      })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
  }, [open, lastSeen]);

  const close = useCallback(() => setOpen(false), []);

  /* Any key leaves, except the keys that operate it. */
  useEffect(() => {
    if (!open) return;
    const OPERATING = new Set(['Tab', 'Enter', ' ', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Shift', 'Control', 'Alt', 'Meta']);
    const onKey = (e: KeyboardEvent) => {
      if (OPERATING.has(e.key)) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open, data]);

  /* A click anywhere leaves. Selecting text does not count as a click. */
  const onClickAnywhere = useCallback(() => {
    if (window.getSelection()?.toString()) return;
    close();
  }, [close]);

  const go = useCallback(
    (to: string) => {
      navigate(to);
      close();
    },
    [navigate, close],
  );

  const win = data?.window;
  const spanParts = useMemo(() => awaySpan(win?.ms ?? awayMs ?? 0), [win?.ms, awayMs]);

  if (!open) return null;

  return (
    <div
      className="thr"
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="thr-masthead"
      onClick={onClickAnywhere}
    >
      <div className="thr__inner">
        {/* -- masthead ------------------------------------------------- */}
        <header className="thr__masthead">
          <span className="eyebrow">Away brief</span>
          <h1 className="thr__title" id="thr-masthead">
            While you were away
          </h1>
          <p className="thr__interval">
            {spanParts.map((p) => (
              <span key={p.u} className="thr__span">
                <span className="thr__spann">{p.n}</span>
                <span className="thr__spanu">{p.u}</span>
              </span>
            ))}
            <span className="thr__intervaltext">
              away · left {stamp(win?.since ?? lastSeen)} · back {stamp(win?.until ?? new Date().toISOString())}
            </span>
          </p>
          {win?.defaulted ? (
            <p className="thr__caveat">No heartbeat on this machine yet — showing the last 24 hours.</p>
          ) : null}
          {win?.clamped ? (
            <p className="thr__caveat">You were away longer than 30 days. This covers the most recent 30.</p>
          ) : null}
          {win?.skewed ? (
            <p className="thr__caveat">The stored heartbeat is in the future. The clock changed; this window is empty.</p>
          ) : null}
          <button className="btn thr__dismiss" ref={closeRef} onClick={close}>
            Dismiss <span className="thr__dismisskey">any key</span>
          </button>
        </header>

        {error ? (
          <div className="thr__card thr__card--error">
            <span className="eyebrow">Brief unavailable</span>
            <p className="thr__empty">
              {error}. The daemon writes this from the vault; start it and reopen the brief from the header.
            </p>
          </div>
        ) : null}

        {loading && !data ? <p className="thr__loading">Reading the interval…</p> : null}

        {data ? (
          <div className="thr__grid">
            {/* -- (d) where you left off -------------------------------- */}
            <Card
              eyebrow="Resume"
              title="Where you left off"
              meta={`${data.projects.length} ${data.projects.length === 1 ? 'project' : 'projects'}`}
              live
              className="thr__resume"
            >
              {data.projects.length === 0 ? (
                <Empty>No project moved in this window. Open a terminal and start one.</Empty>
              ) : (
                <div className="thr__deck">
                  {data.projects.map((p) => (
                    <button
                      key={p.label + p.cwd}
                      type="button"
                      className="thr__proj"
                      onClick={() =>
                        go(
                          `/terminals?${new URLSearchParams({
                            ...(p.knownProject ? { project: p.knownProject } : {}),
                            ...(p.cwd ? { cwd: p.cwd } : {}),
                          }).toString()}`,
                        )
                      }
                      title={p.cwd || p.project}
                    >
                      <span className="thr__projhead">
                        <span className="thr__projname">{p.label}</span>
                        <span className="thr__projn">
                          {p.sessions}
                          <span className="thr__projnu">{p.sessions === 1 ? ' session' : ' sessions'}</span>
                        </span>
                      </span>
                      <span className="thr__projtitle">{p.last?.title ?? '(untitled session)'}</span>
                      <span className="thr__projfoot">
                        <span className={p.last?.status === 'live' ? 'pip pip--live' : 'pip pip--idle'} />
                        {relativeTime(p.lastActivity)} · open terminal
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </Card>

            {/* -- (a,b,e,f) the away rail — THE SIGNATURE ---------------- */}
            <Card
              eyebrow="Interval"
              title="What happened"
              meta={
                <>
                  {data.sessions.count} sessions · {data.inbox.count} drops · {data.deltas.added + data.deltas.changed} notes ·{' '}
                  {data.queue.count} runs
                </>
              }
              className="thr__happened"
            >
              {data.stream.length === 0 ? (
                <Empty>Nothing ran, arrived or changed. The machine was as quiet as you were.</Empty>
              ) : (
                <ol className="thr__rail">
                  <li className="thr__marker thr__marker--now">
                    <span className="thr__cap thr__cap--now" />
                    <span className="thr__markertext">now</span>
                  </li>
                  {data.stream.map((e) => {
                    const to =
                      e.kind === 'session'
                        ? `/fleet?tail=${encodeURIComponent(e.id)}`
                        : e.kind === 'inbox'
                          ? `/ledger?item=${encodeURIComponent(e.id)}`
                          : e.kind === 'run'
                            ? '/queue'
                            : null;
                    const Row = to ? 'button' : 'div';
                    return (
                      <li className="thr__ev" key={`${e.kind}-${e.id}-${e.atEpoch}`}>
                        <span className={`thr__tick thr__tick--${e.kind}`} />
                        <Row
                          {...(to ? { type: 'button' as const, onClick: () => go(to) } : {})}
                          className={`thr__evbody${to ? ' thr__evbody--link' : ''}`}
                        >
                          <span className="thr__when">
                            {e.approximate ? '~' : ''}
                            {relativeTime(e.at)}
                          </span>
                          <span className="thr__evkind">{KIND_LABEL[e.kind]}</span>
                          <span className="thr__evtitle">{e.title}</span>
                          {e.detail ? <span className="thr__evdetail">{e.detail}</span> : null}
                          {e.sub ? (
                            <span className="streamline thr__evsub">
                              <span>{e.sub}</span>
                            </span>
                          ) : null}
                        </Row>
                      </li>
                    );
                  })}
                  <li className="thr__marker thr__marker--left">
                    <span className="thr__cap thr__cap--left" />
                    <span className="thr__markertext">you left · {stamp(win?.since ?? lastSeen)}</span>
                  </li>
                </ol>
              )}
              {data.queue.note ? <p className="thr__note">{data.queue.note}</p> : null}
            </Card>

            {/* -- (c) what is waiting ----------------------------------- */}
            <Card eyebrow="Judgment" title="Waiting on you" meta={String(data.pending.total)} className="thr__waiting">
              <div className="thr__counts">
                <div className="metric">
                  <span className="metric__k">Doctrine</span>
                  <span className="metric__v metric__v--gold">{data.pending.doctrine}</span>
                </div>
                <div className="metric">
                  <span className="metric__k">Wiki</span>
                  <span className="metric__v metric__v--gold">{data.pending.unverified}</span>
                </div>
                <div className="metric">
                  <span className="metric__k">Inbox</span>
                  <span className="metric__v metric__v--gold">{data.pending.inbox}</span>
                </div>
              </div>
              <p className="thr__note">{data.pending.note}</p>
              <button type="button" className="btn btn--go thr__ledger" onClick={() => go('/ledger')}>
                Open the Ledger
              </button>

              {data.inbox.count > 0 ? (
                <>
                  <div className="hr" />
                  <span className="eyebrow eyebrow--dim">Arrived while away</span>
                  <ul className="thr__arrivals">
                    {data.inbox.items.slice(0, 6).map((it) => (
                      <li key={it.name}>
                        <button type="button" onClick={() => go(`/ledger?item=${encodeURIComponent(it.name)}`)}>
                          <span className="thr__arrtitle">{it.title}</span>
                          <span className="thr__arrkind">{it.kind}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}

              <div className="hr" />
              <p className="thr__note">
                Vault · {data.deltas.added} added, {data.deltas.changed} changed
                {data.deltas.sessionNotes ? ` · ${data.deltas.sessionNotes} session notes (bridge)` : ''} · via{' '}
                {data.deltas.method}
              </p>
            </Card>
          </div>
        ) : null}

        {data?.warnings?.length ? (
          <ul className="thr__warnings">
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
