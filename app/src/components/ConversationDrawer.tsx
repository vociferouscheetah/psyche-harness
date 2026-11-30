import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionRow } from '../lib/api';
import { relativeTime } from '../lib/format';

/**
 * Two agents talking, as one timeline.
 *
 * NOT A KNOWLEDGE SURFACE. Psyche is instruments, never knowledge: reading
 * what was said yesterday belongs to the vault, which the bridge writes every
 * minute. This is the live half — is the exchange running, what is it saying
 * now, do I step in — the same affordance as Fleet's one-session tail. So
 * there is no search, no history beyond enough to make the live rows legible,
 * and nothing is persisted.
 *
 * ONE STREAM, MERGED BY THE SERVER. Two EventSources would be the obvious
 * client-side shape and it is wrong twice: Fleet's STREAM_LIMIT is 4 against a
 * 6-connection HTTP/1.1 ceiling, and interleaving two sockets client-side
 * orders rows by whichever was scheduled first, which is not an order at all.
 */

interface Turn {
  seq: number;
  ts: string | null;
  role: 'user' | 'assistant' | 'tool' | 'meta';
  kind: string;
  text: string;
  tool?: string;
  side: 'a' | 'b';
  sessionId: string;
  harness: string;
  live?: boolean;
}

/** How long one side may be silent before we say so. A side waiting on the
    other can sit 30-180s with no output at all. */
const QUIET_AFTER_MS = 6_000;

function clockOf(ts: string | null): string {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '--:--:--' : d.toLocaleTimeString('en-GB', { hour12: false });
}

function useConversation(a: string, b: string) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [state, setState] = useState<'connecting' | 'backfill' | 'live' | 'error' | 'gone'>('connecting');
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    setTurns([]);
    setState('connecting');
    setNote(null);

    const source = new EventSource(`/api/converse?a=${a}&b=${b}&history=120`);

    source.addEventListener('entry', (event) => {
      try {
        const turn = JSON.parse((event as MessageEvent).data) as Turn;
        // Cap the buffer: the DOM is not a log store, and this is a live read.
        setTurns((prev) => (prev.length > 600 ? [...prev.slice(-500), turn] : [...prev, turn]));
        setState((prev) => (turn.live ? 'live' : prev === 'connecting' ? 'backfill' : prev));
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
  }, [a, b]);

  return { turns, state, note };
}

export default function ConversationDrawer({
  a,
  b,
  onClose,
}: {
  a: SessionRow;
  b: SessionRow;
  onClose: () => void;
}) {
  const { turns, state, note } = useConversation(a.id, b.id);
  const logRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const [now, setNow] = useState(() => Date.now());

  /* -- stick to the bottom unless the reader has scrolled up --------------- */
  useEffect(() => {
    const el = logRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const onScroll = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const voice = (side: 'a' | 'b') => (side === 'a' ? a : b);
  const last = turns.length ? turns[turns.length - 1] : null;

  /* IS IT STILL ALIVE. If the last thing said came from one side, the other is
     the one being waited on — and the clock below says for how long. */
  const lastAt = last?.ts ? new Date(last.ts).getTime() : null;
  const quietFor = lastAt && Number.isFinite(lastAt) ? now - lastAt : null;
  const waitingOn =
    state === 'live' && last && quietFor !== null && quietFor > QUIET_AFTER_MS
      ? voice(last.side === 'a' ? 'b' : 'a')
      : null;

  return (
    <>
      <div className="drawer__scrim" onClick={onClose} />
      <aside className="drawer drawer--wide" role="dialog" aria-label="Conversation between two agents">
        <header className="drawer__head">
          <span className="eyebrow">Conversation</span>
          <span className="drawer__spacer" />
          <span
            className={state === 'live' ? 'pip' : state === 'error' ? 'pip pip--warn' : 'pip pip--idle'}
          />
          <span className="drawer__state">{state}</span>
          <button className="ctl" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="cv__voices">
          {(['a', 'b'] as const).map((side) => {
            const s = voice(side);
            return (
              <div className={`cv__voice cv__voice--${side}`} key={side}>
                <span className={s.status === 'live' ? 'pip alive' : 'pip pip--idle'} />
                <span className="cv__who" title={s.title}>
                  {s.title}
                </span>
                <span className="cv__harness">{s.harness || s.sessionKind || 'session'}</span>
                <span className="faint">{relativeTime(s.lastActivity, now)}</span>
              </div>
            );
          })}
        </div>

        <div className="crt drawer__log" ref={logRef} onScroll={onScroll}>
          <div className="cv__log">
            {turns.length === 0 ? (
              <div className="faint">
                {state === 'error'
                  ? 'neither transcript is reachable'
                  : 'reading both transcripts…'}
              </div>
            ) : null}

            {turns.map((turn) => (
              <div
                className={`cv cv--${turn.side} cv--${turn.role}`}
                key={`${turn.seq}-${turn.sessionId}`}
              >
                <div className="cv__gutter">
                  <span className="cv__time">{clockOf(turn.ts)}</span>
                </div>
                <div className="cv__bubble">
                  <div className="cv__label">
                    <span className="cv__speaker">{turn.harness}</span>
                    <span className="cv__role">{turn.role}</span>
                  </div>
                  <div className="cv__text">
                    {turn.kind === 'tool-use' ? (
                      <>
                        <span className="cv__tool">{turn.tool}</span>{' '}
                        <span className="faint">{turn.text}</span>
                      </>
                    ) : (
                      turn.text
                    )}
                  </div>
                </div>
              </div>
            ))}

            {waitingOn ? (
              <div className={`cv cv--${last && last.side === 'a' ? 'b' : 'a'} cv--waiting`}>
                <div className="cv__gutter">
                  <span className="cv__time">{clockOf(new Date(now).toISOString())}</span>
                </div>
                <div className="cv__bubble cv__bubble--waiting">
                  <span className="cv__dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="faint">
                    waiting on {waitingOn.harness || 'the other side'} ·{' '}
                    {Math.floor((quietFor ?? 0) / 1000)}s
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <footer className="drawer__foot">
          <span className="eyebrow eyebrow--dim">
            live read · the archive is the vault&rsquo;s, not this drawer&rsquo;s
          </span>
          <span className="drawer__spacer" />
          {note ? <span className="faint">{note}</span> : null}
        </footer>
      </aside>
    </>
  );
}
