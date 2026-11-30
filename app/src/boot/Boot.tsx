import { useEffect, useRef, useState } from 'react';
import {
  getAgents,
  getGraphCount,
  getHealth,
  getPanes,
  getSessions,
  getTokens,
  type AgentsProbe,
  type GraphCount,
  type Health,
  type PanesPayload,
  type SessionsPayload,
  type TokensPayload,
} from '../lib/api';
import { groupDigits, percent } from '../lib/format';

/**
 * THE BOOT SEQUENCE.
 *
 * A classic power-on self-test: memory check, device probes, blinking block
 * cursor, then the shell fades up behind it.
 *
 * The rule that makes it worth having: EVERY LINE IS A REAL READING. The memory
 * figure is this tab's actual heap ceiling. The note count is a walk of the
 * vault performed a second ago. The agent count came from the supervisor
 * daemon. A boot screen that prints invented numbers is set dressing, and set
 * dressing inside an instrument panel is a lie you will eventually act on. When
 * a probe fails it says so in the warn tone and the sequence carries on — that
 * is also information.
 *
 * Full POST runs once per day (localStorage), or whenever the URL carries
 * `?boot=full`. Every other load gets the short form. Any key skips.
 */

interface Seg {
  text: string;
  cls?: string;
}

type Tone = 'ok' | 'warn' | 'dim';

interface Reading {
  value: string;
  tone?: Tone;
}

const LABEL_WIDTH = 34;
const TICK_MS = 11;
const CHARS_PER_TICK = 2;
const LINE_GAP_MS = 45;

const BOOT_DAY_KEY = 'psyche.boot.day';
const today = () => new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const toneClass = (tone: Tone | undefined) =>
  tone === 'warn' ? 'boot__val boot__val--warn' : tone === 'dim' ? 'boot__val boot__val--dim' : 'boot__val';

function leader(label: string): Seg[] {
  const dots = Math.max(3, LABEL_WIDTH - label.length);
  return [
    { text: label, cls: 'boot__lbl' },
    { text: ` ${'.'.repeat(dots)} `, cls: 'boot__dots' },
  ];
}

/**
 * This tab's real memory ceiling. Chrome exposes the heap limit directly;
 * elsewhere `deviceMemory` is the honest fallback, and if neither exists we say
 * "unreported" rather than print a number nobody measured.
 */
function memoryKilobytes(): number | null {
  const perf = performance as Performance & { memory?: { jsHeapSizeLimit?: number } };
  const heap = perf.memory?.jsHeapSizeLimit;
  if (typeof heap === 'number' && heap > 0) return Math.round(heap / 1024);
  const nav = navigator as Navigator & { deviceMemory?: number };
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0) {
    return Math.round(nav.deviceMemory * 1024 * 1024);
  }
  return null;
}

export default function Boot({ onDone }: { onDone: () => void }) {
  const [lines, setLines] = useState<Seg[][]>([]);
  const [typing, setTyping] = useState<Seg[] | null>(null);
  const [reveal, setReveal] = useState(0);
  const [ready, setReady] = useState(false);
  const [fading, setFading] = useState(false);
  const [full] = useState(() => {
    const forced = new URLSearchParams(location.search).get('boot');
    if (forced === 'full') return true;
    if (forced === 'off') return false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    return localStorage.getItem(BOOT_DAY_KEY) !== today();
  });

  const skipRef = useRef(false);
  const startedRef = useRef(false);
  const doneRef = useRef(false);

  /* -- skip on any key, click or touch ------------------------------------- */
  useEffect(() => {
    const skip = () => {
      skipRef.current = true;
    };
    window.addEventListener('keydown', skip);
    window.addEventListener('mousedown', skip);
    window.addEventListener('touchstart', skip, { passive: true });
    return () => {
      window.removeEventListener('keydown', skip);
      window.removeEventListener('mousedown', skip);
      window.removeEventListener('touchstart', skip);
    };
  }, []);

  /* -- the POST ------------------------------------------------------------ */
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    // Every probe leaves now, in parallel. The typing is paced for a human;
    // the network is not made to wait for it.
    const probes = {
      health: getHealth().catch(() => null) as Promise<Health | null>,
      count: getGraphCount().catch(() => null) as Promise<GraphCount | null>,
      agents: getAgents().catch(() => null) as Promise<AgentsProbe | null>,
      sessions: getSessions().catch(() => null) as Promise<SessionsPayload | null>,
      panes: getPanes().catch(() => null) as Promise<PanesPayload | null>,
      // A cold quota read shells out to two CLIs and takes ~10s. The BIOS asks
      // for whatever is already cached and reports honestly if that is nothing;
      // it never holds the boot screen open waiting for a subprocess.
      tokens: getTokens({ wait: 1200 }).catch(() => null) as Promise<TokensPayload | null>,
    };

    const finish = async () => {
      if (doneRef.current) return;
      doneRef.current = true;
      localStorage.setItem(BOOT_DAY_KEY, today());
      try {
        sessionStorage.setItem('psyche.booted', '1');
      } catch {
        /* sessionStorage unavailable */
      }
      setFading(true);
      await sleep(skipRef.current ? 220 : 540);
      onDone();
    };

    const typeSegs = async (segs: Seg[]) => {
      const total = segs.reduce((n, s) => n + s.text.length, 0);
      if (skipRef.current) {
        setLines((prev) => [...prev, segs]);
        return;
      }
      setTyping(segs);
      for (let n = 0; n <= total; n += CHARS_PER_TICK) {
        if (skipRef.current) break;
        setReveal(n);
        await sleep(TICK_MS);
      }
      setReveal(total);
      setTyping(null);
      setLines((prev) => [...prev, segs]);
    };

    const emit = async (label: string, reading: Reading) => {
      await typeSegs([...leader(label), { text: reading.value, cls: toneClass(reading.tone) }]);
      if (!skipRef.current) await sleep(LINE_GAP_MS);
    };

    const run = async () => {
      if (!full) {
        // The short form: the identity, and nothing you have to wait through.
        setReady(true);
        await sleep(460);
        await finish();
        return;
      }

      await sleep(620); // let the masthead land before the log starts

      /* memory check — typed label, then a counter that climbs to the real value */
      const kb = memoryKilobytes();
      if (kb === null) {
        await emit('Memory check', { value: 'unreported by this browser', tone: 'dim' });
      } else {
        const head = leader('Memory check');
        const frames = 22;
        for (let i = 1; i <= frames; i += 1) {
          if (skipRef.current) break;
          const shown = Math.round((kb * i) / frames);
          const segs = [...head, { text: `${groupDigits(shown)}K`, cls: 'boot__val' }];
          setTyping(segs);
          setReveal(segs.reduce((n, s) => n + s.text.length, 0));
          await sleep(34);
        }
        setTyping(null);
        setLines((prev) => [...prev, [...head, { text: `${groupDigits(kb)}K  OK`, cls: 'boot__val' }]]);
        if (!skipRef.current) await sleep(LINE_GAP_MS);
      }

      /* daemon */
      const health = await probes.health;
      await emit(
        'Psyche daemon',
        health
          ? { value: `v${health.version} · node ${health.node} · port ${health.port}` }
          : { value: 'UNREACHABLE — start it with pnpm start', tone: 'warn' },
      );

      /* vault + note count */
      const count = await probes.count;
      await emit(
        'Vault',
        count
          ? { value: `${count.vault} · ${count.path}` }
          : health?.vaults[0]
            ? { value: `${health.vaults[0].name} · count unavailable`, tone: 'warn' }
            : { value: 'NOT REACHABLE', tone: 'warn' },
      );
      if (count) {
        const top = Object.entries(count.folders)
          .slice(0, 3)
          .map(([k, v]) => `${k} ${v}`)
          .join(' · ');
        await emit('Notes indexed', { value: `${groupDigits(count.notes)} markdown — ${top}` });
      }

      /* projects */
      await emit(
        'Projects',
        health
          ? { value: `${health.projects.length} registered — ${health.projects.join(', ')}` }
          : { value: 'unknown', tone: 'dim' },
      );

      /* agents supervisor */
      const agents = await probes.agents;
      await emit(
        'Agents daemon',
        !agents
          ? { value: 'probe failed', tone: 'warn' }
          : agents.daemon === 'up'
            ? { value: `UP · ${agents.count} known · ${agents.running} running` }
            : { value: `${agents.daemon.toUpperCase()} — ${agents.reason ?? 'no answer'}`, tone: 'warn' },
      );

      /* the fleet, as the bridge sees it */
      const sessions = await probes.sessions;
      await emit(
        'Sessions',
        !sessions
          ? { value: 'unreadable', tone: 'warn' }
          : !sessions.bridged
            ? { value: 'bridge has not written a board yet', tone: 'dim' }
            : { value: `${sessions.count} on the board · ${sessions.live} live` },
      );

      /* quota — and whether the number is measured or merely derived */
      const tokens = await probes.tokens;
      await emit(
        'Quota',
        !tokens
          ? { value: 'unreadable', tone: 'warn' }
          : !tokens.ready
            ? { value: 'reading ccusage / claude-monitor…', tone: 'dim' }
            : tokens.quota.fiveHour.usedPercentage === null
              ? { value: 'no rate-limit source on this machine', tone: 'dim' }
              : {
                  value: `5h ${percent(tokens.quota.fiveHour.usedPercentage)}%${
                    tokens.quota.sevenDay.usedPercentage !== null
                      ? ` · 7d ${percent(tokens.quota.sevenDay.usedPercentage)}%`
                      : ''
                  }${tokens.quota.official ? ' · official' : ' · ESTIMATED'}`,
                  tone: tokens.quota.official ? undefined : 'warn',
                },
      );

      /* conpty */
      const panes = await probes.panes;
      await emit(
        'ConPTY',
        !panes
          ? { value: 'unknown', tone: 'dim' }
          : panes.ok
            ? { value: `node-pty ready · ${panes.live}/${panes.cap} panes` }
            : { value: `UNAVAILABLE — ${panes.error}`, tone: 'warn' },
      );

      setReady(true);
      await sleep(skipRef.current ? 120 : 900);
      await finish();
    };

    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* -- render -------------------------------------------------------------- */

  /**
   * `cursor` puts the block cursor at the caret of the line being typed.
   * A BIOS that types without one is a transcript; the block is what says the
   * machine is doing this now, and it is the brightest thing on the screen.
   */
  const renderSegs = (segs: Seg[], limit = Infinity, key?: string | number, cursor = false) => {
    let used = 0;
    return (
      <span className="boot__line" key={key}>
        {segs.map((seg, i) => {
          const room = limit - used;
          if (room <= 0) return null;
          const text = seg.text.slice(0, room);
          used += text.length;
          return (
            <span className={seg.cls} key={i}>
              {text}
            </span>
          );
        })}
        {cursor ? <span className="cursor" /> : null}
        {'\n'}
      </span>
    );
  };

  return (
    <div className={fading ? 'boot boot--fading' : 'boot'} role="status" aria-label="Psyche boot sequence">
      <div className="boot__inner">
        <div className="boot__masthead">
          <span className="boot__wordmark">
            <img className="boot__logo" src="/butterfly.svg" alt="" />PSYCHE BIOS
          </span>
          <span className="boot__version">v0.1.0</span>
        </div>
        <div className="boot__greek">ψυχή — soul, and butterfly</div>
        <div className="boot__rule" />

        <div className="boot__log">
          {lines.map((segs, i) => renderSegs(segs, Infinity, i))}
          {typing ? renderSegs(typing, reveal, 'typing', true) : null}
          {ready ? (
            <span className="boot__ready">
              Psyche ready <span className="cursor" />
            </span>
          ) : null}
        </div>
      </div>

      <div className="boot__foot">
        <span>{full ? 'power-on self-test' : 'warm start'}</span>
        <span className="boot__foot-spacer" />
        <span>press any key to skip</span>
      </div>
    </div>
  );
}
