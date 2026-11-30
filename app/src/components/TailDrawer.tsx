import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getResumeEligibility,
  resume as postResume,
  type ResumeEligibility,
  type ResumeResult,
  type SessionRow,
} from '../lib/api';
import { duration, relativeTime } from '../lib/format';

/**
 * The tail drawer — a live read of one session's transcript over SSE.
 *
 * It works for ANY session, including ones started in a plain terminal
 * window. The transcript file on disk is the whole interface; nothing has to
 * have been launched from Psyche for this to show it.
 *
 * The drawer also carries the resume affordance, and deliberately shows the
 * *refusal* as prominently as the action: a session that has been quiet for
 * four minutes is not resumable, and the reason (two writers on one transcript)
 * is worth more on screen than a greyed-out button.
 */

interface Entry {
  seq: number;
  ts: string | null;
  role: 'user' | 'assistant' | 'tool' | 'meta';
  kind: string;
  text: string;
  tool?: string;
  isError?: boolean;
  sidechain?: boolean;
  live?: boolean;
}

const ROLE_LABEL: Record<string, string> = {
  user: 'user',
  tool: 'result',
  meta: 'meta',
};

function clockOf(ts: string | null): string {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toLocaleTimeString('en-GB', { hour12: false });
}

function useTail(sessionId: string | null) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<'connecting' | 'backfill' | 'live' | 'error' | 'gone'>('connecting');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    setEntries([]);
    setState('connecting');
    setNote(null);

    const source = new EventSource(`/api/tail/${sessionId}?history=80`);

    source.addEventListener('entry', (event) => {
      try {
        const entry = JSON.parse((event as MessageEvent).data) as Entry;
        // Cap the buffer: a long session is megabytes and the DOM is not a log store.
        setEntries((prev) => (prev.length > 600 ? [...prev.slice(-500), entry] : [...prev, entry]));
        setState((prev) => (entry.live ? 'live' : prev === 'connecting' ? 'backfill' : prev));
      } catch {
        /* a malformed frame is skipped, never fatal */
      }
    });

    source.addEventListener('ready', () => setState('live'));

    source.addEventListener('meta', (event) => {
      try {
        const meta = JSON.parse((event as MessageEvent).data) as { kind: string; message?: string };
        if (meta.kind === 'gone') setState('gone');
        setNote(meta.message ?? meta.kind);
      } catch {
        /* ignore */
      }
    });

    source.onerror = () => {
      // EventSource reconnects on its own; only say "error" if it never opened.
      setState((prev) => (prev === 'connecting' ? 'error' : prev));
    };

    return () => source.close();
  }, [sessionId]);

  return { entries, state, note };
}

export default function TailDrawer({ session, onClose }: { session: SessionRow; onClose: () => void }) {
  const { entries, state, note } = useTail(session.id);
  const logRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);

  const [eligibility, setEligibility] = useState<ResumeEligibility | null>(null);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ResumeResult | null>(null);

  /* -- stick to the bottom unless the reader has scrolled up --------------- */
  useEffect(() => {
    const el = logRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const onScroll = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }, []);

  /* -- may we resume? asked on open and kept fresh ------------------------- */
  useEffect(() => {
    let alive = true;
    const check = () => {
      getResumeEligibility(session.id)
        .then((e) => alive && setEligibility(e))
        .catch(() => alive && setEligibility(null));
    };
    check();
    const id = setInterval(check, 20_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [session.id]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const send = async () => {
    if (!prompt.trim() || sending) return;
    setSending(true);
    setResult(null);
    try {
      const res = await postResume({ sessionId: session.id, prompt: prompt.trim() });
      setResult(res);
      if (res.ok) setPrompt('');
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'request failed' });
    } finally {
      setSending(false);
    }
  };

  const eligible = eligibility?.eligible === true;

  return (
    <>
      <div className="drawer__scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={`Transcript tail — ${session.title}`}>
        <header className="drawer__head">
          <span className="eyebrow">Transcript tail</span>
          <span className="drawer__spacer" />
          <span className={state === 'live' ? 'pip' : state === 'error' ? 'pip pip--warn' : 'pip pip--idle'} />
          <span className="drawer__state">{state}</span>
          <button className="ctl" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="drawer__meta">
          <h2 className="drawer__title">{session.title}</h2>
          <dl className="kv">
            <dt>session</dt>
            <dd className="mono">{session.id}</dd>
            <dt>project</dt>
            <dd>
              {session.project} <span className="faint">{session.cwd}</span>
            </dd>
            <dt>last activity</dt>
            <dd>
              {relativeTime(session.lastActivity)} <span className="faint">{session.lastActivity ?? ''}</span>
            </dd>
            {session.noteUri ? (
              <>
                <dt>note</dt>
                <dd>
                  <a className="link" href={session.noteUri}>
                    {session.notePath} ↗
                  </a>
                </dd>
              </>
            ) : null}
          </dl>
        </div>

        <div className="crt drawer__log" ref={logRef} onScroll={onScroll}>
          <div className="drawer__logbody">
            {entries.length === 0 ? (
              <div className="faint">
                {state === 'error' ? 'no transcript reachable for this session' : 'reading transcript…'}
              </div>
            ) : null}
            {entries.map((entry) => (
              <div
                className={`tl tl--${entry.role} ${entry.sidechain ? 'tl--sidechain' : ''}`}
                key={`${entry.seq}-${entry.ts ?? ''}`}
              >
                <span className="tl__time">{clockOf(entry.ts)}</span>
                <span className={entry.role === 'user' ? 'tl__role tl__role--user' : 'tl__role'}>
                  {entry.role === 'assistant' ? session.harness || 'agent' : (ROLE_LABEL[entry.role] ?? entry.role)}
                </span>
                <span className="tl__body">
                  {entry.kind === 'tool-use' ? (
                    <>
                      <span className="tl__tool">{entry.tool}</span>{' '}
                      <span className="tl__dim">{entry.text}</span>
                    </>
                  ) : entry.kind === 'thinking' ? (
                    <span className="tl__think">{entry.text || '(thinking)'}</span>
                  ) : entry.kind === 'tool-result' ? (
                    <span className={entry.isError ? 'tl__error' : 'tl__dim'}>{entry.text}</span>
                  ) : (
                    <span className="tl__text">{entry.text}</span>
                  )}
                </span>
              </div>
            ))}
            {note ? <div className="tl__note">{note}</div> : null}
          </div>
        </div>

        <footer className="drawer__foot">
          <span className="eyebrow">Resume</span>
          {eligibility === null ? (
            <p className="drawer__refusal">checking whether this session is cold enough…</p>
          ) : eligible ? (
            <>
              <textarea
                className="field"
                rows={2}
                value={prompt}
                placeholder={`continue ${session.id.slice(0, 8)}…`}
                onChange={(e) => setPrompt(e.target.value)}
              />
              <div className="drawer__actions">
                <span className="faint">
                  idle {duration(eligibility.idleMs)} · threshold {duration(eligibility.requiredIdleMs)}
                </span>
                <span className="drawer__spacer" />
                <button className="ctl" onClick={send} disabled={sending || !prompt.trim()}>
                  {sending ? 'sending…' : 'Resume'}
                </button>
              </div>
            </>
          ) : (
            <p className="drawer__refusal">
              <strong>Refused — session is warm.</strong> Active {relativeTime(eligibility.lastActivity)}
              {eligibility.sidechainActive ? ' (a subagent is writing)' : ''}. Resuming now would put two
              writers on one transcript. Eligible in {duration(eligibility.waitMs)}, or open it in a
              terminal pane instead.
            </p>
          )}

          {result ? (
            <p className={result.ok ? 'drawer__result' : 'drawer__result drawer__result--warn'}>
              {result.ok
                ? `dispatched — pid ${result.pid ?? '?'}${result.log ? ` · log ${result.log}` : ''}`
                : (result.message ?? result.error ?? 'refused')}
            </p>
          ) : null}
        </footer>
      </aside>
    </>
  );
}
