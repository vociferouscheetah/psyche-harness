import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
// 0.18 is xterm 5's companion. 0.19 is xterm 6's: its dispose reads
// `_core._store`, which 5.5 has not got, so every pane teardown throws inside
// React's cleanup and the whole app goes black on leaving Terminals.
import { WebglAddon } from '@xterm/addon-webgl';
import { PtySocket, type PaneKind } from '../lib/ptyClient';
import { makeSgrClamp } from '../lib/sgrClamp';
import type { PaneSummary, ProfileStatus } from '../lib/api';
import {
  XTERM_OPTIONS,
  xtermTheme,
  TERM_SIZE_MAX,
  TERM_SIZE_MIN,
  clampTermSize,
  termBaseSize,
  xtermLineHeight,
  forgetLineRatios,
} from '../lib/xtermTheme';
import { bytes as fmtBytes } from '../lib/format';

/**
 * One pane of the terminal wall: an xterm.js viewport onto a server-owned pty.
 *
 * The pane does not own the process, which is why reload behaves the way it
 * does — on mount it asks the server whether its slot is already running and,
 * if so, reattaches and takes the replayed scrollback. Nothing here has to be
 * "restored"; it was never lost.
 *
 * Kill is the only thing that ends a session, and it is a button a human has to
 * press. Closing the tab detaches. Being DOCKED — shrunk to a strip because a
 * sibling took focus — is not even that: the pane stays mounted, attached and
 * readable, just narrow.
 *
 * Pure-black ground, a persisted per-pane size control, and a header that is
 * itself the focus handle.
 */

type Status = 'idle' | 'connecting' | 'attached' | 'exited' | 'error';

const STATUS_LABEL: Record<Status, string> = {
  idle: 'empty',
  connecting: 'linking',
  attached: 'live',
  exited: 'exited',
  error: 'error',
};

const FALLBACK_PROFILES: ProfileStatus[] = [
  { name: 'opus', label: 'Claude (Opus 5.5)', harness: 'claude', model: 'claude-opus-5-5', effort: 'max', tier: 'frontier', available: true, why: null },
  { name: 'fable', label: 'Claude (Fable 5.2)', harness: 'claude', model: 'claude-fable-5-2', effort: 'max', tier: 'frontier', available: true, why: null },
  { name: 'argon', label: 'Gemini (Argon)', harness: 'agy', model: 'gemini-4-argon-high', effort: null, tier: 'frontier', available: true, why: null },
  { name: 'grok', label: 'Grok (4.7)', harness: 'grok', model: 'grok-4.7', effort: 'xhigh', tier: 'frontier', available: true, why: null },
  { name: 'sonnet', label: 'Claude (Sonnet 5.5)', harness: 'claude', model: 'claude-sonnet-5-5', effort: 'high', tier: 'worker', available: true, why: null },
  { name: 'flash', label: 'Gemini (Flash)', harness: 'agy', model: 'gemini-3.8-flash-high', effort: null, tier: 'worker', available: true, why: null },
  { name: 'qwen', label: 'Qwen (Local)', harness: 'grok', model: 'qwen-local', effort: null, tier: 'local', available: false, why: 'probe unreachable (http://127.0.0.1:11434/v1/models)' },
  { name: 'hermes', label: 'Hermes (Local)', harness: 'hermes', model: 'qwen-local', effort: null, tier: 'local', available: false, why: 'hermes not on PATH' },
  { name: 'shell', label: 'Shell', harness: 'shell', model: null, effort: null, tier: null, available: true, why: null },
];

interface Props {
  paneId: string;
  index: number;
  projects: string[];
  profiles?: ProfileStatus[];
  /** True when this pane has taken the stage. */
  focused: boolean;
  /** True when a SIBLING has the stage and this pane is a strip in the dock. */
  docked: boolean;
  onToggleFocus: (paneId: string) => void;
  onRegistry?: (panes: PaneSummary[], cap: number, live: number) => void;
  /**
   * Bumped by the page's SPAWN ALL. Every idle pane spawns on the change, each
   * with its own remembered project and kind — never a shared guess.
   */
  spawnSignal?: number;
}

const prefKey = (paneId: string, field: string) => `psyche.pane.${paneId}.${field}`;

/** The resting default: the first project psyche.config.json lists. */
const defaultProject = (list: string[]) => list[0] ?? '';

type Renderer = 'dom' | 'webgl';
const RENDERER_KEY = 'psyche.term.renderer';
const RENDERER_DEFAULT: Renderer = 'webgl';
function termRenderer(): Renderer {
  const q = new URLSearchParams(location.search).get('renderer');
  const stored = q ?? localStorage.getItem(RENDERER_KEY) ?? RENDERER_DEFAULT;
  return stored === 'dom' ? 'dom' : 'webgl';
}
/** The theme for a renderer: WebGL wants a transparent ground under the glow.
    Built from the live tokens; `xtermTheme` falls back to the literal table if
    they cannot be read. */
function themeFor(focused: boolean, renderer: Renderer) {
  const base = xtermTheme(focused);
  return renderer === 'webgl' ? { ...base, background: '#00000000' } : base;
}

/** The human's own size adjustment, in pixels, relative to the design token. */
function readStep(paneId: string): number {
  const raw = Number.parseInt(localStorage.getItem(prefKey(paneId, 'sizestep')) ?? '', 10);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(12, Math.max(-6, raw));
}

export default function TerminalPane({
  paneId,
  index,
  projects,
  profiles: propProfiles,
  focused,
  docked,
  onToggleFocus,
  onRegistry,
  spawnSignal = 0,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sockRef = useRef<PtySocket | null>(null);
  const sizeRef = useRef({ cols: 100, rows: 30 });
  /** Which renderer actually mounted — WebGL can refuse, and then the DOM one is it. */
  const rendererRef = useRef<Renderer>('dom');
  /** The layout refit, hoisted so the size control can trigger one too. */
  const refitRef = useRef<() => void>(() => {});
  /** spawn(), hoisted the same way: the mount effect's key handler needs it. */
  const spawnRef = useRef<() => void>(() => {});
  /** Input typed or pasted before the pty could accept it. Flushed on attach. */
  const pendingInput = useRef<string[]>([]);

  const [status, setStatus] = useState<Status>('idle');
  const [pane, setPane] = useState<PaneSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkUp, setLinkUp] = useState(false);
  const [helloProfiles, setHelloProfiles] = useState<ProfileStatus[] | null>(null);
  const [project, setProject] = useState(
    () => localStorage.getItem(prefKey(paneId, 'project')) ?? defaultProject(projects),
  );
  const [kind, setKind] = useState<PaneKind>(
    () => (localStorage.getItem(prefKey(paneId, 'kind')) as PaneKind) ?? 'opus',
  );
  const [sizeStep, setSizeStep] = useState(() => readStep(paneId));

  const effectiveProfiles = useMemo(
    () =>
      helloProfiles && helloProfiles.length > 0
        ? helloProfiles
        : propProfiles && propProfiles.length > 0
          ? propProfiles
          : FALLBACK_PROFILES,
    [helloProfiles, propProfiles],
  );

  // Pickers are refs as well as state: the socket callbacks fire outside React's
  // render cycle and must read the *current* choice, not a captured one.
  const projectRef = useRef(project);
  const kindRef = useRef(kind);
  const statusRef = useRef(status);
  const dockedRef = useRef(docked);
  projectRef.current = project;
  kindRef.current = kind;
  statusRef.current = status;
  dockedRef.current = docked;

  useEffect(() => {
    localStorage.setItem(prefKey(paneId, 'project'), project);
  }, [paneId, project]);
  useEffect(() => {
    if (projects.length === 0) return;
    setProject((prev) => (prev && projects.includes(prev) ? prev : defaultProject(projects)));
  }, [projects]);
  useEffect(() => {
    localStorage.setItem(prefKey(paneId, 'kind'), kind);
  }, [paneId, kind]);
  useEffect(() => {
    if (!effectiveProfiles.length) return;
    const match = effectiveProfiles.find((p) => p.name === kind && p.available);
    if (!match) {
      const firstAvail = effectiveProfiles.find((p) => p.available);
      if (firstAvail) setKind(firstAvail.name);
    }
  }, [effectiveProfiles, kind]);
  useEffect(() => {
    localStorage.setItem(prefKey(paneId, 'sizestep'), String(sizeStep));
  }, [paneId, sizeStep]);

  const termSize = useMemo(
    () => clampTermSize(termBaseSize(focused) + sizeStep),
    [focused, sizeStep],
  );

  /* -- terminal + socket, created once per pane ---------------------------- */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const renderer = termRenderer();
    const term = new Terminal(
      renderer === 'webgl'
        ? { ...XTERM_OPTIONS, allowTransparency: true, theme: themeFor(false, 'webgl') }
        : XTERM_OPTIONS,
    );
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    let webgl: WebglAddon | null = null;
    if (renderer === 'webgl') {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          addon.dispose();
          webgl = null;
          host.classList.remove('is-webgl');
        });
        term.loadAddon(addon);
        webgl = addon;
        host.classList.add('is-webgl');
      } catch {
        webgl = null;
      }
    }
    rendererRef.current = webgl ? 'webgl' : 'dom';
    termRef.current = term;
    fitRef.current = fit;

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      if (event.key === 'Escape' && (event.shiftKey || event.ctrlKey)) return false;

      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return true;
      const key = event.key.toLowerCase();

      if (key === 'v') return false;

      if (key === 'c' && !event.shiftKey && term.hasSelection()) {
        setTimeout(() => term.clearSelection(), 0);
        return false;
      }
      if (key === 'c' && event.shiftKey) return false;

      return true;
    });

    try {
      if (!dockedRef.current) {
        fit.fit();
        sizeRef.current = { cols: term.cols, rows: term.rows };
      }
    } catch {
      /* the pane is not laid out yet; the ResizeObserver will catch up */
    }

    const clamp = makeSgrClamp();

    const HOLD_LIMIT = 64 * 1024;
    const hold = (d: string) => {
      const held = pendingInput.current;
      if (held.reduce((n, s) => n + s.length, 0) + d.length > HOLD_LIMIT) return;
      held.push(d);
    };

    const socket = new PtySocket({
      onStatus: (s) => {
        if (s === 'open') setLinkUp(true);
        if (s === 'closed') setLinkUp(false);
        if (s === 'connecting') setStatus((prev) => (prev === 'attached' ? 'connecting' : prev));
        if (s === 'closed') setStatus((prev) => (prev === 'attached' ? 'connecting' : prev));
      },
      onHello: ({ ok, error: err, profiles: srvProfiles }) => {
        if (Array.isArray(srvProfiles) && srvProfiles.length > 0) {
          setHelloProfiles(srvProfiles);
        }
        if (!ok) {
          setStatus('error');
          setError(err ?? 'node-pty unavailable');
        }
      },
      onPanes: (list, cap, live) => {
        onRegistry?.(list, cap, live);
        const mine = list.find((p) => p.id === paneId);
        setPane(mine ?? null);
        if (!mine) {
          setStatus((prev) => (prev === 'error' ? prev : 'idle'));
          return;
        }
        if (!mine.exited) {
          setStatus((prev) => {
            if (prev === 'attached') return prev;
            socket.reattach(paneId, sizeRef.current.cols, sizeRef.current.rows);
            return 'connecting';
          });
        }
      },
      onAttached: (p, replay) => {
        clamp.reset();
        setPane(p);
        if (p.kind) setKind(p.kind);
        setError(null);
        setStatus(p.exited ? 'exited' : 'attached');
        if (!replay) term.clear();
        term.focus();
        if (pendingInput.current.length) {
          const held = pendingInput.current.join('');
          pendingInput.current = [];
          if (!p.exited) socket.input(held);
        }
      },
      onData: (data) => term.write(clamp(data)),
      onExit: (code) => {
        setStatus('exited');
        setPane((prev) => (prev ? { ...prev, exited: true, exitCode: code } : prev));
      },
      onError: (message, code) => {
        setError(message);
        if (code !== 'NO_PANE') setStatus('error');
      },
    });
    sockRef.current = socket;
    socket.connect();

    const onKey = term.onData((d) => {
      const status = statusRef.current;
      if (status === 'idle' || status === 'error') {
        spawnRef.current();
        if (d.length > 1) hold(d);
        return;
      }
      if (status === 'connecting') {
        hold(d);
        return;
      }
      socket.input(d);
    });

    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (dockedRef.current) return;
        try {
          fit.fit();
        } catch {
          return;
        }
        if (term.cols !== sizeRef.current.cols || term.rows !== sizeRef.current.rows) {
          sizeRef.current = { cols: term.cols, rows: term.rows };
          socket.resize(term.cols, term.rows);
        }
      });
    };
    refitRef.current = refit;
    const observer = new ResizeObserver(refit);
    observer.observe(host);
    window.addEventListener('resize', refit);

    let fontsAlive = true;
    void document.fonts.ready.then(() => {
      if (!fontsAlive) return;
      forgetLineRatios();
      term.options.fontFamily = `${XTERM_OPTIONS.fontFamily} `;
      term.options.fontFamily = XTERM_OPTIONS.fontFamily;
      term.options.lineHeight = xtermLineHeight(term.options.fontSize ?? XTERM_OPTIONS.fontSize);
      refit();
    });

    return () => {
      fontsAlive = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', refit);
      onKey.dispose();
      refitRef.current = () => {};
      socket.close();
      webgl?.dispose();
      term.dispose();
      termRef.current = null;
      sockRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  /* -- size and focus brightness ------------------------------------------- */
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = termSize;
    term.options.lineHeight = xtermLineHeight(termSize);
    term.options.theme = themeFor(focused, rendererRef.current);
    refitRef.current();
  }, [termSize, focused]);

  const spawn = useCallback(() => {
    const socket = sockRef.current;
    if (!socket) return;
    if (!projectRef.current) {
      setError('no project yet — the daemon has not sent its list');
      return;
    }
    setError(null);
    setStatus('connecting');
    termRef.current?.clear();
    socket.attach({
      pane: paneId,
      project: projectRef.current,
      kind: kindRef.current,
      cols: sizeRef.current.cols,
      rows: sizeRef.current.rows,
      spawn: true,
    });
  }, [paneId]);
  spawnRef.current = spawn;

  useEffect(() => {
    if (!spawnSignal) return;
    if (statusRef.current !== 'idle' && statusRef.current !== 'error') return;
    if (!projectRef.current) return;
    spawn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spawnSignal]);

  const kill = useCallback(() => {
    sockRef.current?.kill(paneId);
  }, [paneId]);

  const clear = useCallback(() => {
    sockRef.current?.dispose(paneId);
    termRef.current?.clear();
    termRef.current?.reset();
    setPane(null);
    setStatus('idle');
    setError(null);
  }, [paneId]);

  const nudge = useCallback((by: number) => {
    setSizeStep((prev) => Math.min(12, Math.max(-6, prev + by)));
  }, []);

  const live = status === 'attached';
  const numeral = String(index + 1).padStart(2, '0');
  const cls = [
    'pane',
    `pane--${status}`,
    focused ? 'is-focused pane--focused' : '',
    docked ? 'pane--docked' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      className={cls}
      data-pane={paneId}
      style={{ ['--pane-term-size' as string]: `${termSize}px` }}
    >
      <header className="pane__head">
        <button
          className="pane__grab"
          aria-pressed={focused}
          onClick={() => onToggleFocus(paneId)}
          title={focused ? 'back to the 2×2 wall' : 'give this pane the stage'}
        >
          <span
            className={
              live ? 'pip pip--live' : status === 'exited' ? 'pip pip--warn' : 'pip pip--idle'
            }
          />
          <span className="pane__label">
            PANE <span className="pane__numeral">{numeral}</span>
          </span>
          {docked && pane ? <span className="pane__where">{kind}</span> : null}
        </button>

        <select
          className="ctl ctl--select"
          value={project}
          disabled={live || status === 'connecting'}
          onChange={(e) => setProject(e.target.value)}
          title="project directory the pty is spawned in"
        >
          {projects.length === 0 ? <option value="">no projects</option> : null}
          {projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        <select
          className="ctl ctl--select ctl--narrow"
          value={kind}
          disabled={live || status === 'connecting'}
          onChange={(e) => setKind(e.target.value as PaneKind)}
          title="agent profile or plain shell"
        >
          {effectiveProfiles.map((p) => (
            <option
              key={p.name}
              value={p.name}
              disabled={!p.available}
              title={
                p.available
                  ? `${p.label}${p.tier ? ` · tier: ${p.tier}` : ''}`
                  : `${p.label} — ${p.why ?? 'unavailable'}`
              }
            >
              {p.available ? p.name : `${p.name} (off)`}
            </option>
          ))}
        </select>

        <span className="pane__spacer" />
        <span className="pane__status">{STATUS_LABEL[status]}</span>

        <span className="pane__size" title={`terminal text — ${termSize}px`}>
          <button
            className="ctl ctl--icon"
            onClick={() => nudge(-1)}
            disabled={termSize <= TERM_SIZE_MIN}
            aria-label="smaller terminal text"
          >
            −
          </button>
          <span className="pane__sizeval">{termSize}</span>
          <button
            className="ctl ctl--icon"
            onClick={() => nudge(1)}
            disabled={termSize >= TERM_SIZE_MAX}
            aria-label="larger terminal text"
          >
            +
          </button>
        </span>

        {status === 'idle' || status === 'error' ? (
          <button className="ctl" onClick={spawn} disabled={!project}>
            Spawn
          </button>
        ) : null}
        {status === 'attached' || status === 'connecting' ? (
          <button
            className="ctl ctl--warn"
            onClick={kill}
            title="terminate the pty on the server — the only thing that ends a session"
          >
            Kill
          </button>
        ) : null}
        {status === 'exited' ? (
          <button className="ctl" onClick={clear} title="drop the dead pane and its scrollback">
            Clear
          </button>
        ) : null}
      </header>

      <div
        className={focused ? 'crt pane__crt crt--focus' : 'crt pane__crt'}
        onClick={() => {
          if (statusRef.current === 'idle' || statusRef.current === 'error') spawn();
          else termRef.current?.focus();
        }}
      >
        <div className="pane__xterm" ref={hostRef} />
        {status === 'idle' && !error ? (
          <div className="pane__empty">
            <span className="pane__emptyline">no process</span>
            <span className="pane__emptyline">
              {'>'} click to spawn — {kind} in {project || '…'} <span className="cursor" />
            </span>
            <span className="pane__hint">
              the server owns this pty · closing the tab detaches, it never kills
            </span>
          </div>
        ) : null}
      </div>

      <footer className="pane__foot">
        {error ? (
          <span className="pane__err">{error}</span>
        ) : !linkUp ? (
          <span className="pane__err">daemon link — reconnecting…</span>
        ) : pane ? (
          <>
            <span className="pane__k">pid</span> <span className="pane__v">{pane.pid}</span>
            <span className="pane__k">·</span>
            <span className="pane__k pane__path">{pane.cwd}</span>
            <span className="pane__spacer" />
            <span className="pane__v">
              {pane.cols}×{pane.rows}
            </span>
            <span className="pane__k">·</span>
            <span className="pane__v">{fmtBytes(pane.bytes)}</span>
          </>
        ) : (
          <span className="pane__k">
            slot {paneId} — idle
          </span>
        )}
      </footer>
    </section>
  );
}
