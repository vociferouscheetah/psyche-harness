import { useCallback, useEffect, useRef, useState } from 'react';
import { SectionHead } from '../components/SectionHead';
import TerminalPane from '../components/TerminalPane';
import { getPanes, type PaneSummary, type ProfileStatus, type Health } from '../lib/api';

/**
 * I. — TERMINALS
 *
 * Four panes, hard cap, on a full-viewport wall. The resting shape is a 2×2
 * because that is the shape of a cockpit: everything visible at once, nothing
 * hidden behind a tab. A fifth pane is refused by the server with a reason
 * rather than silently queued.
 *
 * FOCUS. Click a pane's header and it takes the stage; the other three dock
 * as strips down the right and KEEP RUNNING — the server owns the ptys, so
 * docking is a layout change and nothing more. Escape restores the wall.
 *
 * Every pty lives in the server process. Reload this page and the panes come
 * back with their scrollback — the browser was only ever a viewport.
 */

const PANE_IDS = ['pane-1', 'pane-2', 'pane-3', 'pane-4'];

export default function Terminals({ health }: { health: Health | null }) {
  const [cap, setCap] = useState(4);
  const [live, setLive] = useState(0);
  const [ptyError, setPtyError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileStatus[] | undefined>(health?.pty?.profiles);
  /** Which pane, if any, has the stage. Docked panes keep running. */
  const [focus, setFocus] = useState<string | null>(null);
  /** Bumped by SPAWN ALL; every idle pane answers it once. */
  const [spawnSignal, setSpawnSignal] = useState(0);

  const toggleFocus = useCallback((id: string) => {
    setFocus((prev) => (prev === id ? null : id));
  }, []);

  // The socket callbacks fire on every registry change; a ref keeps the handler
  // identity stable so the panes are not torn down and rebuilt on each one.
  const registryRef = useRef<(panes: PaneSummary[], cap: number, live: number) => void>(() => {});
  registryRef.current = (_panes, nextCap, nextLive) => {
    setCap(nextCap);
    setLive(nextLive);
  };
  const onRegistry = useCallback((panes: PaneSummary[], c: number, l: number) => {
    registryRef.current(panes, c, l);
  }, []);

  // A page that has not opened a socket yet still deserves an honest header.
  useEffect(() => {
    const controller = new AbortController();
    getPanes(controller.signal)
      .then((p) => {
        setCap(p.cap);
        setLive(p.live);
        setPtyError(p.ok ? null : p.error);
        if (Array.isArray(p.profiles) && p.profiles.length > 0) setProfiles(p.profiles);
      })
      .catch(() => {
        /* the status bar already reports an unreachable server */
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (health?.pty?.profiles?.length && !profiles?.length) {
      setProfiles(health.pty.profiles);
    }
  }, [health, profiles]);

  useEffect(() => {
    if (!focus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inTerminal = (e.target as HTMLElement | null)?.closest?.('.xterm') != null;
      if (inTerminal && !e.shiftKey && !e.ctrlKey) return;
      e.preventDefault();
      setFocus(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);

  const projects = health?.projects ?? [];

  return (
    <div className="page page--fill">
      <SectionHead
        numeral="I"
        title="Terminals"
        meta={
          <span className="paneline">
            <span className="paneline__cap">
              {Array.from({ length: cap }, (_, i) => (
                <span key={i} className={i < live ? 'paneline__slot is-live' : 'paneline__slot'} />
              ))}
            </span>
            <span>
              <span className="num">{live}</span>
              <span className="faint">/{cap} live</span>
            </span>
            <button
              className="btn"
              onClick={() => setSpawnSignal((n) => n + 1)}
              disabled={live >= cap}
              title="spawn every empty slot, each in its own remembered project"
            >
              Spawn all
            </button>
            <button
              className="btn"
              aria-pressed={focus != null}
              onClick={() => setFocus((prev) => (prev ? null : PANE_IDS[0]))}
              title={focus ? 'restore the 2×2 wall (Esc)' : 'give pane 01 the stage'}
            >
              {focus ? 'Tile all · Esc' : 'Focus 01'}
            </button>
          </span>
        }
      />

      {ptyError ? (
        <p className="stub panewall__alert">
          <strong>node-pty is not loadable.</strong> {ptyError} — run pnpm rebuild node-pty
          (README, Troubleshooting).
        </p>
      ) : null}

      <div className="focusgrid panewall" data-focus={focus ?? undefined}>
        {PANE_IDS.map((id, i) => (
          <TerminalPane
            key={id}
            paneId={id}
            index={i}
            projects={projects}
            profiles={profiles}
            focused={focus === id}
            docked={focus != null && focus !== id}
            onToggleFocus={toggleFocus}
            onRegistry={onRegistry}
            spawnSignal={spawnSignal}
          />
        ))}
      </div>
    </div>
  );
}
