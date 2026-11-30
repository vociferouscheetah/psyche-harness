import { useCallback, useEffect, useMemo, useState } from 'react';
import { Panel } from '../components/Panel';
import { SectionHead } from '../components/SectionHead';
import ConversationDrawer from '../components/ConversationDrawer';
import TailDrawer from '../components/TailDrawer';
import {
  dispatch as postDispatch,
  getSessions,
  type DispatchResult,
  type Health,
  type SessionRow,
  type SessionsPayload,
} from '../lib/api';
import { relativeTime, usd, DASH } from '../lib/format';

/**
 * II. — FLEET
 *
 * Every session on one board, read from the vault notes bridge.py writes plus
 * the multi-harness adapters (`claude`, `agy`, `grok`).
 */

/** Live, or quiet for less than this. The ACTIVE band is "what is happening". */
const ACTIVE_WINDOW_MS = 10 * 60_000;

const STREAM_LIMIT = 4;
const VISIBLE_ROWS = 40;
const CLUSTER_MIN = 3;

const STATUS_ORDER: Record<string, number> = { live: 0, idle: 1, done: 2 };

/* -------------------------------------------------------- the tail line ---- */

interface TailEntry {
  role: 'user' | 'assistant' | 'tool' | 'meta';
  kind: string;
  text: string;
  tool?: string;
  isError?: boolean;
}

function previewOf(entry: TailEntry): string {
  const text = (entry.text ?? '').replace(/\s+/g, ' ').trim();
  if (entry.kind === 'tool-use') return `${entry.tool ?? 'tool'} ${text}`.trim();
  if (entry.kind === 'thinking') return text ? `thinking · ${text}` : 'thinking…';
  if (entry.kind === 'tool-result') return entry.isError ? `error · ${text}` : text;
  if (entry.role === 'user') return `⟵ ${text}`;
  return text;
}

function useTailPreview(sessionId: string | null, enabled: boolean) {
  const [line, setLine] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);

  useEffect(() => {
    if (!sessionId || !enabled) {
      setLine(null);
      setStreaming(false);
      return;
    }
    let alive = true;
    const source = new EventSource(`/api/tail/${sessionId}?history=1`);

    source.addEventListener('entry', (event) => {
      if (!alive) return;
      try {
        const entry = JSON.parse((event as MessageEvent).data) as TailEntry;
        const text = previewOf(entry);
        if (text) setLine(text);
      } catch {
        /* a malformed frame is skipped, never fatal */
      }
    });
    source.addEventListener('ready', () => alive && setStreaming(true));
    source.onerror = () => alive && setStreaming(false);

    return () => {
      alive = false;
      source.close();
    };
  }, [sessionId, enabled]);

  return { line, streaming };
}

/* ------------------------------------------------------- the live card ----- */

function ActiveCard({
  session,
  now,
  stream,
  onOpen,
  pair,
  onPair,
}: {
  session: SessionRow;
  now: number;
  stream: boolean;
  onOpen: () => void;
  /** `a` — this card is the first voice. `candidate` — a first voice is
      chosen and clicking this one opens the conversation. */
  pair: 'none' | 'a' | 'candidate';
  onPair: () => void;
}) {
  const { line, streaming } = useTailPreview(session.id, stream);
  const isLive = session.status === 'live';

  return (
    <article className={isLive ? 'card card--alive' : 'card'}>
      <div className="card__head">
        <span className={isLive ? 'pip alive' : 'pip pip--idle'} title={session.status} />
        <span
          className="card__title"
          title={session.autoTitled ? `${session.title} (auto-titled by model)` : session.title}
        >
          {session.title}
          {session.autoTitled ? <span className="faint"> · auto</span> : null}
        </span>
      </div>

      <div className="card__meta">
        <span>{session.project || DASH}</span>
        <span>{session.harness || session.sessionKind || 'session'}</span>
        <span>{relativeTime(session.lastActivity, now)}</span>
      </div>

      <div className={line ? 'streamline' : 'streamline streamline--idle'}>
        <span>
          {line ??
            (stream
              ? streaming
                ? 'attached — waiting for the next line'
                : 'reading the transcript…'
              : `${STREAM_LIMIT} tails at a time · open this one to follow it`)}
        </span>
      </div>

      <div className="card__foot">
        <button className="ctl" onClick={onOpen}>
          Tail
        </button>
        <button
          className={pair === 'a' ? 'ctl ctl--paired' : 'ctl'}
          onClick={onPair}
          aria-pressed={pair === 'a'}
          title={
            pair === 'a'
              ? 'first voice chosen — pick the second, or click again to cancel'
              : pair === 'candidate'
                ? 'watch these two talk'
                : 'pick this as the first voice of a conversation'
          }
        >
          {pair === 'a' ? 'Voice A ✓' : pair === 'candidate' ? 'Talk ↔' : 'Pair'}
        </button>
        <span className="card__spacer" />
        {session.noteUri ? (
          <a className="link" href={session.noteUri} title={session.notePath}>
            note ↗
          </a>
        ) : null}
      </div>
    </article>
  );
}

/* --------------------------------------------------------- the history ----- */

type HistoryItem =
  | { kind: 'row'; id: string; session: SessionRow }
  | { kind: 'cluster'; id: string; rows: SessionRow[]; project: string; sessionKind: string };

const isUntitled = (title: string) => !title.trim() || /^\(untitled/i.test(title.trim());

export function clusterKey(s: SessionRow, now: number): string | null {
  if (!isUntitled(s.title)) return null;
  const t = Date.parse(s.lastActivity ?? '');
  const bucket = Number.isNaN(t) ? 'unknown' : String(Math.floor((now - t) / 3_600_000));
  return `${s.project}|${s.sessionKind}|${bucket}`;
}

export function clusterHistory(rows: SessionRow[], now: number): HistoryItem[] {
  const counts = new Map<string, SessionRow[]>();
  for (const s of rows) {
    const key = clusterKey(s, now);
    if (!key) continue;
    const group = counts.get(key);
    if (group) group.push(s);
    else counts.set(key, [s]);
  }

  const out: HistoryItem[] = [];
  const emitted = new Set<string>();
  for (const s of rows) {
    const key = clusterKey(s, now);
    const group = key ? counts.get(key) : undefined;
    if (!key || !group || group.length < CLUSTER_MIN) {
      out.push({ kind: 'row', id: s.id, session: s });
      continue;
    }
    if (emitted.has(key)) continue;
    emitted.add(key);
    out.push({
      kind: 'cluster',
      id: `cluster:${key}`,
      rows: group,
      project: s.project,
      sessionKind: s.sessionKind || 'session',
    });
  }
  return out;
}

function HistoryRow({
  session,
  now,
  open,
  onOpen,
  pair,
  onPair,
}: {
  session: SessionRow;
  now: number;
  open: boolean;
  onOpen: () => void;
  pair: 'none' | 'a' | 'candidate';
  onPair: () => void;
}) {
  return (
    <div
      className={`ftable__row ${open ? 'is-open' : ''}`}
      role="row"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <span className="ftable__c ftable__c--pip">
        <span
          className={
            session.status === 'live'
              ? 'pip'
              : session.status === 'done'
                ? 'pip pip--warn'
                : 'pip pip--idle'
          }
          title={session.status}
        />
      </span>
      <span
        className="ftable__c ftable__c--title"
        title={session.autoTitled ? `${session.title} (auto-titled by model)` : session.title}
      >
        {session.title}
        {session.autoTitled ? <span className="faint"> · auto</span> : null}
      </span>
      <span className="ftable__c ftable__c--proj">{session.project || DASH}</span>
      <span className="ftable__c ftable__c--kind faint">
        {session.harness || session.sessionKind || DASH}
      </span>
      <span className="ftable__c ftable__c--when">{relativeTime(session.lastActivity, now)}</span>
      <span className="ftable__c ftable__c--cost num">{usd(session.costUsd)}</span>
      <span className="ftable__c ftable__c--act">
        {/* Pairing lives here as well as on the live cards. An exchange is
            usually watched while both sides are hot, but a side that has been
            quiet for ten minutes has left the deck — and that is exactly when
            you want to go back and read what they said to each other. */}
        <button
          className={pair === 'a' ? 'link link--paired' : 'link'}
          onClick={(e) => {
            e.stopPropagation();
            onPair();
          }}
          title={
            pair === 'a'
              ? 'first voice chosen — pick the second, or click again to cancel'
              : pair === 'candidate'
                ? 'watch these two talk'
                : 'pick this as the first voice of a conversation'
          }
        >
          {pair === 'a' ? 'A ✓' : pair === 'candidate' ? 'talk ↔' : 'pair'}
        </button>
        {session.noteUri ? (
          <a
            className="link"
            href={session.noteUri}
            onClick={(e) => e.stopPropagation()}
            title={session.notePath}
          >
            note ↗
          </a>
        ) : null}
      </span>
    </div>
  );
}

/* --------------------------------------------------------------- page ------ */

let lastFleet: SessionsPayload | null = null;

export default function Fleet({ health }: { health: Health | null }) {
  const [payload, setPayload] = useState<SessionsPayload | null>(lastFleet);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<SessionRow | null>(null);
  /* Two clicks, no new page: the first card picked becomes voice A, the next
     one opens the conversation. Clicking A again cancels. */
  const [pairA, setPairA] = useState<SessionRow | null>(null);
  const [convo, setConvo] = useState<{ a: SessionRow; b: SessionRow } | null>(null);
  const choosePair = useCallback((s: SessionRow) => {
    setPairA((first) => {
      if (!first) return s;
      if (first.id === s.id) return null;
      setConvo({ a: first, b: s });
      return first;
    });
  }, []);
  const [now, setNow] = useState(() => Date.now());
  const [liveOnly, setLiveOnly] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  // Dispatch box
  const projects = health?.projects ?? [];
  const [project, setProject] = useState('');
  const [prompt, setPrompt] = useState('');
  const [dry, setDry] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<DispatchResult | null>(null);

  useEffect(() => {
    if (!project && projects.length) setProject(projects[0]);
  }, [projects, project]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const next = await getSessions();
        lastFleet = next;
        if (!alive) return;
        setPayload(next);
        setErr(null);
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : 'unreachable');
      }
    };
    void tick();
    const id = setInterval(tick, 10_000);
    const clock = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      alive = false;
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);

  const sorted = useMemo(() => {
    const rows = payload?.sessions ?? [];
    const filtered = liveOnly ? rows.filter((s) => s.status === 'live') : rows;
    return [...filtered].sort((a, b) => {
      const s = (STATUS_ORDER[a.status] ?? 3) - (STATUS_ORDER[b.status] ?? 3);
      if (s !== 0) return s;
      return String(b.lastActivity ?? '').localeCompare(String(a.lastActivity ?? ''));
    });
  }, [payload, liveOnly]);

  const { active, history } = useMemo(() => {
    const act: SessionRow[] = [];
    const hist: SessionRow[] = [];
    for (const s of sorted) {
      const t = Date.parse(s.lastActivity ?? '');
      const fresh = !Number.isNaN(t) && now - t < ACTIVE_WINDOW_MS;
      if (s.status === 'live' || fresh) act.push(s);
      else hist.push(s);
    }
    return { active: act, history: hist };
  }, [sorted, now]);

  const items = useMemo(() => clusterHistory(history, now), [history, now]);
  const shown = showAll ? items : items.slice(0, VISIBLE_ROWS);
  const collapsedCount = useMemo(
    () => items.reduce((n, i) => n + (i.kind === 'cluster' ? i.rows.length - 1 : 0), 0),
    [items],
  );

  const send = async () => {
    if (!prompt.trim() || !project || sending) return;
    setSending(true);
    setResult(null);
    try {
      setResult(await postDispatch({ project, prompt: prompt.trim(), mode: 'bg', dryRun: dry }));
      if (!dry) setPrompt('');
    } catch (e) {
      setResult({ ok: false, dryRun: dry, error: e instanceof Error ? e.message : 'request failed' });
    } finally {
      setSending(false);
    }
  };

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="page page--flow">
      <SectionHead
        numeral="II"
        title="Fleet"
        meta={
          <span>
            <span className="num">{active.length}</span>
            <span className="faint"> active of </span>
            <span className="num">{payload?.count ?? 0}</span>
            {payload && !payload.bridged ? <span className="faint"> · bridge idle</span> : null}
          </span>
        }
      />

      <div className="ig">
        <section className="ig-12 active">
          <div className="active__head">
            <span className="eyebrow">Active</span>
            <span className="eyebrow eyebrow--dim">
              live, or quiet under ten minutes · tail streams from the transcript
            </span>
          </div>
          {active.length ? (
            <div className="deck">
              {active.map((s, i) => (
                <ActiveCard
                  key={s.id}
                  session={s}
                  now={now}
                  stream={i < STREAM_LIMIT}
                  onOpen={() => setOpen(s)}
                  pair={pairA ? (pairA.id === s.id ? 'a' : 'candidate') : 'none'}
                  onPair={() => choosePair(s)}
                />
              ))}
            </div>
          ) : (
            <div className="panel">
              <div className="panel__body">
                <p className="stub stub--tight">
                  {err
                    ? `Could not read the board: ${err}`
                    : 'Nothing running. A quiet machine, not a broken one — dispatch a background agent below, or open a terminal pane.'}
                </p>
              </div>
            </div>
          )}
        </section>

        <Panel
          span={8}
          label="Dispatch — background agent"
          right={<span className="eyebrow eyebrow--dim">claude --bg -p</span>}
        >
          <div className="dispatch">
            <div className="dispatch__row">
              <label className="eyebrow eyebrow--dim" htmlFor="dispatch-project">
                Project
              </label>
              <select
                id="dispatch-project"
                className="ctl ctl--select"
                value={project}
                onChange={(e) => setProject(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="dispatch__spacer" />
              <button
                className="ctl"
                aria-pressed={dry}
                onClick={() => setDry((v) => !v)}
                title="show the exact argv without spawning anything"
              >
                Dry run
              </button>
              <button
                className="ctl"
                onClick={send}
                disabled={sending || !prompt.trim() || !project}
              >
                {sending ? 'sending…' : dry ? 'Preview' : 'Send as --bg'}
              </button>
            </div>

            <textarea
              className="field"
              rows={3}
              value={prompt}
              placeholder="the whole task, with its terminal condition written into it"
              onChange={(e) => setPrompt(e.target.value)}
            />

            {result ? (
              <pre className={result.ok ? 'dispatch__out' : 'dispatch__out dispatch__out--warn'}>
                {result.dryRun && result.argv
                  ? `${result.exe}\n  ${result.argv.join('\n  ')}\n  cwd ${result.cwd}`
                  : result.ok
                    ? `accepted · ${result.elapsedMs ?? 0}ms${result.sessionId ? `\nsession ${result.sessionId}` : ''}\n${result.stdout ?? ''}`
                    : (result.error ?? result.stderr ?? 'dispatch failed')}
              </pre>
            ) : (
              <p className="faint dispatch__hint">
                A background agent runs unattended. Give it a terminal condition, or it will decide
                for itself when it is finished.
              </p>
            )}
          </div>
        </Panel>

        <Panel
          span={4}
          label="Supervisor"
          emphasis
          right={
            <span className="eyebrow eyebrow--dim">
              {err ? 'unreachable' : (payload?.source ?? 'vault notes')}
            </span>
          }
        >
          <div className="supervisor">
            <div className="metric">
              <span className="metric__k">Daemon</span>
              <span className={health ? 'metric__v' : 'metric__v metric__v--none'}>
                {health ? 'up' : 'waiting'}
              </span>
            </div>
            <div className="metric">
              <span className="metric__k">Active</span>
              <span className={active.length ? 'metric__v' : 'metric__v metric__v--none'}>
                {active.length}
              </span>
            </div>
            <div className="metric">
              <span className="metric__k">Known</span>
              <span className="metric__v">{payload?.count ?? 0}</span>
            </div>
            <div className="metric">
              <span className="metric__k">Streaming</span>
              <span className="metric__v">
                {Math.min(active.length, STREAM_LIMIT)}
                <small>of {STREAM_LIMIT}</small>
              </span>
            </div>
          </div>
          <p className="faint supervisor__note">
            The bridge writes one note per session once a minute. This board reads those notes,
            plus Antigravity and Grok sessions from their own folders.
          </p>
        </Panel>

        <Panel
          span={12}
          label="History"
          bodyless
          right={
            <span className="dispatch__row">
              <span className="eyebrow eyebrow--dim">
                {collapsedCount ? `${collapsedCount} runs clustered · ` : ''}
                wiki/sessions/live
              </span>
              <button className="ctl" aria-pressed={liveOnly} onClick={() => setLiveOnly((v) => !v)}>
                Live only
              </button>
            </span>
          }
        >
          {items.length === 0 ? (
            <div className="panel__body">
              <p className="stub">
                {err
                  ? `Could not read the board: ${err}`
                  : payload && !payload.bridged
                    ? 'The bridge has not written any session notes yet. It runs once a minute as the scheduled task Psyche-Bridge.'
                    : 'No finished sessions in the last 24 hours.'}
              </p>
            </div>
          ) : (
            <div className="ftable" role="table">
              <div className="ftable__head" role="row">
                <span className="ftable__c ftable__c--pip" />
                <span className="ftable__c ftable__c--title">Session</span>
                <span className="ftable__c ftable__c--proj">Project</span>
                <span className="ftable__c ftable__c--kind">Kind</span>
                <span className="ftable__c ftable__c--when">Last activity</span>
                <span className="ftable__c ftable__c--cost">Cost</span>
                <span className="ftable__c ftable__c--act" />
              </div>

              {shown.map((item) =>
                item.kind === 'row' ? (
                  <HistoryRow
                    key={item.id}
                    session={item.session}
                    now={now}
                    open={open?.id === item.session.id}
                    onOpen={() => setOpen(item.session)}
                    pair={pairA ? (pairA.id === item.session.id ? 'a' : 'candidate') : 'none'}
                    onPair={() => choosePair(item.session)}
                  />
                ) : (
                  <div key={item.id}>
                    <div
                      className="rowgroup"
                      role="row"
                      tabIndex={0}
                      aria-expanded={expanded.has(item.id)}
                      onClick={() => toggle(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggle(item.id);
                        }
                      }}
                    >
                      <span className="rowgroup__caret">{expanded.has(item.id) ? '▾' : '▸'}</span>
                      <span className="rowgroup__n">{item.rows.length}</span>
                      <span>untitled runs</span>
                      <span className="faint">
                        {item.project} · {item.sessionKind}
                      </span>
                      <span className="rowgroup__spacer" />
                      <span className="faint">
                        {relativeTime(item.rows[item.rows.length - 1].lastActivity, now)} —{' '}
                        {relativeTime(item.rows[0].lastActivity, now)}
                      </span>
                    </div>
                    {expanded.has(item.id)
                      ? item.rows.map((s) => (
                          <HistoryRow
                            key={s.id}
                            session={s}
                            now={now}
                            open={open?.id === s.id}
                            onOpen={() => setOpen(s)}
                            pair={pairA ? (pairA.id === s.id ? 'a' : 'candidate') : 'none'}
                            onPair={() => choosePair(s)}
                          />
                        ))
                      : null}
                  </div>
                ),
              )}

              {items.length > shown.length ? (
                <button className="ftable__more" onClick={() => setShowAll(true)}>
                  showing {shown.length} of {items.length} — the bridge keeps 24 hours · show all
                </button>
              ) : null}
            </div>
          )}
        </Panel>
      </div>

      {open ? <TailDrawer session={open} onClose={() => setOpen(null)} /> : null}
      {convo ? (
        <ConversationDrawer
          a={convo.a}
          b={convo.b}
          onClose={() => {
            setConvo(null);
            setPairA(null);
          }}
        />
      ) : null}
    </div>
  );
}
