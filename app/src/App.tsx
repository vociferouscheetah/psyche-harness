import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { NAV } from './nav';
import { getHealth, getLedgerCount, type Health, type LedgerCount } from './lib/api';
import Boot from './boot/Boot';
import Terminals from './pages/Terminals';
import Fleet from './pages/Fleet';
import Queue from './pages/Queue';
import Siela from './pages/Siela';
import Tokens from './pages/Tokens';
import Ledger from './pages/Ledger';
import Anamnesis, { AnamnesisAffordance } from './components/Anamnesis';

/** Scanlines default ON, faint. Persisted so the choice survives a reload. */
function useScanlines() {
  const [on, setOn] = useState<boolean>(() => localStorage.getItem('psyche.scanlines') !== 'off');
  useEffect(() => {
    document.documentElement.dataset.scanlines = on ? 'on' : 'off';
    localStorage.setItem('psyche.scanlines', on ? 'on' : 'off');
  }, [on]);
  return [on, setOn] as const;
}

/** Poll /api/health so the status bar tells the truth about the daemon. */
function useHealth() {
  const [health, setHealth] = useState<Health | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const h = await getHealth();
        if (alive) {
          setHealth(h);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : 'unreachable');
      }
    };
    void tick();
    const id = setInterval(tick, 10_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return { health, err };
}

/**
 * Poll the Ledger's two numbers so the status bar can say "3 need you" without
 * anyone opening the Ledger: a docket nobody visits is a docket nobody decides.
 */
function useLedgerCount() {
  const [count, setCount] = useState<LedgerCount | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const c = await getLedgerCount();
        if (alive) setCount(c.ok ? c : null);
      } catch {
        if (alive) setCount(null);
      }
    };
    void tick();
    const id = setInterval(tick, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return count;
}

const clock = () => new Date().toLocaleTimeString('en-GB', { hour12: false });

/**
 * Skip the boot screen when `?boot=off` is in the URL or this tab's session has
 * already booted (`psyche.booted` in sessionStorage).
 */
function shouldSkipBoot(): boolean {
  const forced = new URLSearchParams(location.search).get('boot');
  if (forced === 'full') return false;
  if (forced === 'off') {
    try {
      sessionStorage.setItem('psyche.booted', '1');
    } catch {
      /* sessionStorage unavailable */
    }
    return true;
  }
  try {
    if (sessionStorage.getItem('psyche.booted') === '1') return true;
  } catch {
    /* sessionStorage unavailable */
  }
  return false;
}

export default function App() {
  const [scanlines, setScanlines] = useScanlines();
  const { health, err } = useHealth();
  const ledger = useLedgerCount();
  const [now, setNow] = useState(clock);
  const [booting, setBooting] = useState(() => !shouldSkipBoot());
  const [booted, setBooted] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(clock()), 1000);
    return () => clearInterval(id);
  }, []);

  const shellClass = booting ? 'shell shell--booting' : booted ? 'shell shell--revealed' : 'shell';

  return (
    <>
      {booting ? (
        <Boot
          onDone={() => {
            setBooting(false);
            setBooted(true);
          }}
        />
      ) : null}

      <div className={shellClass}>
        <div className="brand">
          <span className="brand__mark">
            <img className="brand__logo" src="/butterfly.svg" alt="" />
            Psyche
          </span>
        </div>

        <header className="header">
          <span className="eyebrow eyebrow--dim">Agentic OS</span>
          <span className="header__spacer" />
          <span className="header__stat">
            <span className={err ? 'pip pip--warn' : 'pip'} />
            <span>{err ? 'server unreachable' : `server :${health?.port ?? '----'}`}</span>
          </span>
          {/* The away brief, one click away; it shows how long you were gone, and opens
              by itself after a night away. */}
          <AnamnesisAffordance />
          <button
            className="btn"
            aria-pressed={scanlines}
            onClick={() => setScanlines((v) => !v)}
            title="CRT scanline overlay"
          >
            Scanlines
          </button>
        </header>

        <nav className="nav">
          {NAV.map((group) => (
            <div className="nav__group" key={group.label}>
              <div className="nav__grouphead">
                <span className="nav__numeral">{group.numeral}.</span>
                <span className="nav__grouplabel">{group.label}</span>
              </div>
              {group.items.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  className={({ isActive }) => (isActive ? 'nav__item is-active' : 'nav__item')}
                >
                  {item.label}
                  <span className="nav__key">{item.numeral}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <main className="work">
          <div className="work__inner">
            <Routes>
              <Route path="/" element={<Navigate to="/terminals" replace />} />
              <Route path="/terminals" element={<Terminals health={health} />} />
              <Route path="/fleet" element={<Fleet health={health} />} />
              <Route path="/queue" element={<Queue />} />
              <Route path="/siela" element={<Siela />} />
              <Route path="/tokens" element={<Tokens health={health} />} />
              <Route path="/ledger" element={<Ledger />} />
              <Route path="*" element={<Navigate to="/terminals" replace />} />
            </Routes>
          </div>
        </main>

        <footer className="status">
          <span className="status__seg">
            <span className={err ? 'pip pip--warn' : 'pip'} />
            <span className="status__value">{err ? 'offline' : 'linked'}</span>
          </span>
          <span className="status__seg">
            vault <span className="status__value">{health?.vaults[0]?.name ?? '—'}</span>
          </span>
          <span className="status__seg">
            projects <span className="num">{health?.projects.length ?? 0}</span>
          </span>
          <span className="status__seg">
            panes <span className="num">{health?.pty?.live ?? 0}</span>
            <span className="faint">/{health?.pty?.cap ?? 4}</span>
          </span>
          <span className="status__seg" title="the Ledger — items that need your decision / everything waiting">
            ledger{' '}
            <span className={ledger && ledger.major > 0 ? 'num' : 'status__value'}>{ledger?.major ?? '—'}</span>
            <span className="faint">/{ledger?.total ?? '—'}</span>
          </span>
          <span className="status__spacer" />
          <span className="status__seg">
            node <span className="status__value">{health?.node ?? '—'}</span>
          </span>
          <span className="status__seg">
            <span className="num">{now}</span>
          </span>
        </footer>

        {/* Last child, so it paints above the shell; `armed` gates only the
            automatic appearance, so a brief never opens over the boot screen. */}
        <Anamnesis armed={!booting} />
      </div>
    </>
  );
}
