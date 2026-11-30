import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SectionHead } from '../components/SectionHead';
import { Panel } from '../components/Panel';
import { relativeTime, DASH } from '../lib/format';
import '../ledger.css';

/**
 * VI. — THE LEDGER  ·  decided by the human
 *
 * Every other page in Psyche watches something. This one is the only place the
 * app is allowed to change the vault, and it can only do it when you press a
 * key. Three consequences shape the whole design:
 *
 *  1. **The docket is spines, not cards.** A page of expanded cards is a page
 *     nobody reads, so one item is open — the cursor — and the rest are one
 *     line each. `--edge-lit` marks the open one and nothing else: it means
 *     "the thing happening now".
 *
 *  2. **The diff well is the signature.** A destructive keystroke does not act.
 *     It asks the server for a dry run and opens a well under the decision
 *     showing the literal line about to change — `-` the old bytes, `+` the new,
 *     with the file and line number. Enter is the only thing that writes. The
 *     write contract stops being a policy and becomes something you can read.
 *
 *  3. **Nothing here composes.** The four strings this page can cause to be
 *     written are fixed in `server/src/routes/ledger.js`. The UI chooses WHICH
 *     item and WHETHER; it never chooses what the bytes say.
 *
 * Typography: Cormorant appears exactly once, in the section head. An entry
 * heading is data, so it wears Plex Mono — the display face has a 28px floor,
 * and a docket of 28px serif rows is not an instrument. Decision prose is
 * `--text`; the `--phos-*` ladder carries titles, labels and counts.
 */

/* ------------------------------------------------------------------ types -- */

interface DoctrineItem {
  kind: 'doctrine';
  file: string;
  entry: string;
  line: number;
  decision: string;
  why: string;
  receipts: number;
  anchor: string;
  obsidian: string;
  major: boolean;
}

interface WikiItem {
  kind: 'wiki';
  file: string;
  title: string;
  folder: string;
  provenance: string;
  updated: string;
  disputed?: string;
  major: boolean;
  mtime: string | null;
  obsidian: string;
}

interface InboxItem {
  kind: 'inbox';
  file: string;
  name: string;
  title: string;
  heading: string;
  provenance: string;
  date: string;
  major: boolean;
  mtime: string;
  ageMs: number;
  bytes: number;
  obsidian: string;
}

interface PendingPayload {
  ok: boolean;
  at: string;
  vault: string;
  counts: { doctrine: number; wiki: number; inbox: number; total: number; major: number };
  doctrine: {
    items: DoctrineItem[];
    files: string[];
    totals: { entries: number; adopted: number; struck: number; pending: number };
  };
  wiki: {
    items: WikiItem[];
    total: number;
    verified: number;
    excluded: { sessionRecords: number; unstamped: number; why: string };
  };
  inbox: { items: InboxItem[] };
  log: { present: boolean; count: number; recent: { at: string; action: string; file: string; entry: string }[] };
  error?: string;
}

interface Counter {
  id: string;
  k: string;
  v: number | null;
  of?: number;
  unit?: string;
  source: string;
  present?: boolean;
  note?: string | null;
}

interface InstrumentsPayload {
  ok: boolean;
  counters: Counter[];
  logTypes: Record<string, number>;
  doctrine: { adopted: number; struck: number; pending: number; entries: number };
  error?: string;
}

interface DiffLine {
  sign: string;
  n: number;
  text: string;
}

interface Diff {
  file: string;
  kind?: string;
  line?: number;
  before: string;
  after: string;
  hunk: DiffLine[];
  bytesBefore?: number;
  bytesAfter?: number;
}

interface ActResult {
  ok: boolean;
  refused?: string;
  error?: string;
  wrote: boolean;
  file?: string;
  entry?: string;
  to?: string;
  diff?: Diff;
}

type Kind = 'doctrine' | 'wiki' | 'inbox';
type Action = 'adopt' | 'strike' | 'verify' | 'dismiss';

interface Row {
  id: string;
  kind: Kind;
  file: string;
  entry?: string;
  title: string;
  /** The one line shown when the row is a spine. */
  spine: string;
  obsidian: string;
  /** Needs a human: a pending decision, a dispute, or your own words. */
  major: boolean;
  doctrine?: DoctrineItem;
  wiki?: WikiItem;
  inbox?: InboxItem;
}

/**
 * MAJORS ONLY, BY DEFAULT. Most of a full docket is assisted wiki notes waiting
 * to be *used* and harvest digests waiting for nothing, and a page that opens on
 * a hundred and fifty rows is a page nobody opens. So it opens on what actually
 * needs a keystroke; the rest is one toggle away, and the toggle is remembered.
 */
const SHOW_ALL_KEY = 'psyche.ledger.showAll';

/* -------------------------------------------------------------------- api -- */

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}

async function act(body: {
  kind: Kind;
  file: string;
  entry?: string;
  action: Action;
  dryRun?: boolean;
}): Promise<ActResult> {
  const r = await fetch('/api/ledger/act', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await r.json()) as ActResult;
}

/* ------------------------------------------------------------------- keys -- */

/**
 * What each key writes, stated in the same words the server uses. This array is
 * the keyboard map, the legend in the rail, and the label on the confirm line —
 * one source, so the page cannot promise a transformation the server does not
 * perform.
 */
const KEYS: {
  key: string;
  action: Action;
  kind: Kind;
  label: string;
  writes: string;
  verb: string;
}[] = [
  { key: 'a', action: 'adopt', kind: 'doctrine', label: 'adopt', writes: '**Status:** adopted (today)', verb: 'adopted' },
  { key: 's', action: 'strike', kind: 'doctrine', label: 'strike', writes: '**Status:** struck (today)', verb: 'struck' },
  { key: 'v', action: 'verify', kind: 'wiki', label: 'verify', writes: 'verified: true', verb: 'verified' },
  { key: 'd', action: 'dismiss', kind: 'inbox', label: 'dismiss', writes: 'moved to .trash/', verb: 'dismissed' },
];

const KIND_LABEL: Record<Kind, string> = {
  doctrine: 'Doctrine — written by the model, decided by you',
  wiki: 'Wiki — unverified notes',
  inbox: '+Inbox — drops awaiting triage',
};

/* -------------------------------------------------------------- diff well -- */

/** The signature. The literal bytes, before Enter. */
function DiffWell({
  diff,
  action,
  busy,
  error,
}: {
  diff: Diff | null;
  action: Action;
  busy: boolean;
  error: string | null;
}) {
  const spec = KEYS.find((k) => k.action === action);
  return (
    <div className="ldg-well" role="group" aria-label="pending write">
      <div className="ldg-well__head">
        {/* `.eyebrow` is faint by default and gold is opt-in; the well is the
            one loud thing on this page, so its label is the page's one gold
            eyebrow. */}
        <span className="eyebrow eyebrow--gold">dry run · nothing is written yet</span>
        <span className="ldg-well__file mono">
          {diff?.file ?? DASH}
          {diff?.line ? <span className="faint"> · line {diff.line}</span> : null}
        </span>
      </div>

      {error ? (
        <p className="ldg-well__error">{error}</p>
      ) : busy || !diff ? (
        <p className="ldg-well__wait faint">asking the server what this would change…</p>
      ) : diff.kind === 'move' ? (
        <div className="ldg-diff">
          <div className="ldg-diff__row ldg-diff__row--del">
            <span className="ldg-diff__sign">-</span>
            <span className="ldg-diff__text">{diff.before}</span>
          </div>
          <div className="ldg-diff__row ldg-diff__row--add">
            <span className="ldg-diff__sign">+</span>
            <span className="ldg-diff__text">{diff.after}</span>
          </div>
        </div>
      ) : (
        <div className="ldg-diff">
          {diff.hunk.map((l, i) => (
            <div
              className={
                l.sign === '-'
                  ? 'ldg-diff__row ldg-diff__row--del'
                  : l.sign === '+'
                    ? 'ldg-diff__row ldg-diff__row--add'
                    : 'ldg-diff__row'
              }
              key={`${l.sign}${l.n}-${i}`}
            >
              <span className="ldg-diff__sign">{l.sign === ' ' ? '' : l.sign}</span>
              <span className="ldg-diff__n">{l.n}</span>
              <span className="ldg-diff__text">{l.text || ' '}</span>
            </div>
          ))}
        </div>
      )}

      <div className="ldg-well__foot">
        {error ? (
          <span className="faint">Esc to close. Nothing was written.</span>
        ) : (
          <>
            <kbd className="ldg-kbd ldg-kbd--go">Enter</kbd>
            <span className="ldg-well__confirm">
              {spec?.label} — write <span className="mono">{spec?.writes}</span>
            </span>
            <span className="ldg-well__spacer" />
            <kbd className="ldg-kbd">Esc</kbd>
            <span className="faint">cancel</span>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- page -- */

const POLL_MS = 60_000;

export default function Ledger() {
  const [payload, setPayload] = useState<PendingPayload | null>(null);
  const [inst, setInst] = useState<InstrumentsPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);

  const [armed, setArmed] = useState<{ id: string; action: Action } | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [wellBusy, setWellBusy] = useState(false);
  const [wellError, setWellError] = useState<string | null>(null);

  const [deferred, setDeferred] = useState<Set<string>>(() => new Set());
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const [flash, setFlash] = useState<string | null>(null);
  const [showAll, setShowAll] = useState<boolean>(() => localStorage.getItem(SHOW_ALL_KEY) === '1');
  useEffect(() => {
    localStorage.setItem(SHOW_ALL_KEY, showAll ? '1' : '0');
  }, [showAll]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const alive = useRef(true);

  /* -- load ---------------------------------------------------------- */

  const load = useCallback(async () => {
    try {
      const [p, i] = await Promise.all([
        getJSON<PendingPayload>('/api/ledger/pending'),
        getJSON<InstrumentsPayload>('/api/ledger/instruments'),
      ]);
      if (!alive.current) return;
      setPayload(p);
      setInst(i);
      setErr(p.ok ? null : (p.error ?? 'the ledger could not be read'));
    } catch (e) {
      if (alive.current) setErr(e instanceof Error ? e.message : 'unreachable');
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  // Poll, but never while a write is armed: the list must not move under a
  // confirm, and a refresh that re-sorted the docket mid-keystroke would aim
  // Enter at a different item than the one on screen.
  const isArmed = armed !== null;
  useEffect(() => {
    if (isArmed) return undefined;
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [isArmed, load]);

  /* -- rows ---------------------------------------------------------- */

  const rows = useMemo<Row[]>(() => {
    if (!payload?.ok) return [];
    const out: Row[] = [];
    for (const d of payload.doctrine.items) {
      out.push({
        id: `doctrine:${d.file}#${d.entry}`,
        kind: 'doctrine',
        file: d.file,
        entry: d.entry,
        title: d.entry,
        spine: d.decision,
        obsidian: d.obsidian,
        major: d.major !== false,
        doctrine: d,
      });
    }
    for (const w of payload.wiki.items) {
      out.push({
        id: `wiki:${w.file}`,
        kind: 'wiki',
        file: w.file,
        title: w.title,
        spine: w.disputed ? `disputed: ${w.disputed}` : w.folder,
        obsidian: w.obsidian,
        major: Boolean(w.major),
        wiki: w,
      });
    }
    for (const b of payload.inbox.items) {
      out.push({
        id: `inbox:${b.file}`,
        kind: 'inbox',
        file: b.file,
        title: b.title,
        spine: b.heading,
        obsidian: b.obsidian,
        major: Boolean(b.major),
        inbox: b,
      });
    }
    return out.filter((r) => !deferred.has(r.id) && (showAll || r.major));
  }, [payload, deferred, showAll]);

  const hiddenMinor = payload?.ok && !showAll ? Math.max(0, payload.counts.total - payload.counts.major) : 0;

  const current = rows[Math.min(cursor, Math.max(0, rows.length - 1))] ?? null;

  useEffect(() => {
    if (cursor > rows.length - 1) setCursor(Math.max(0, rows.length - 1));
  }, [rows.length, cursor]);

  // Keep the open item in view. `nearest` so j/k does not slam the list around.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-open="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor, rows.length]);

  /* -- the two-step ------------------------------------------------- */

  const arm = useCallback(
    async (row: Row, action: Action) => {
      setArmed({ id: row.id, action });
      setDiff(null);
      setWellError(null);
      setWellBusy(true);
      try {
        const r = await act({ kind: row.kind, file: row.file, entry: row.entry, action, dryRun: true });
        if (!alive.current) return;
        if (r.ok && r.diff) setDiff(r.diff);
        else setWellError(r.error ? `${r.refused ?? 'refused'} — ${r.error}` : 'the server refused to preview this');
      } catch (e) {
        if (alive.current) setWellError(e instanceof Error ? e.message : 'unreachable');
      } finally {
        if (alive.current) setWellBusy(false);
      }
    },
    [],
  );

  const disarm = useCallback(() => {
    setArmed(null);
    setDiff(null);
    setWellError(null);
    setWellBusy(false);
  }, []);

  const confirm = useCallback(async () => {
    if (!armed || !current || wellBusy || wellError) return;
    const row = rows.find((r) => r.id === armed.id);
    if (!row) return;
    setWellBusy(true);
    try {
      const r = await act({ kind: row.kind, file: row.file, entry: row.entry, action: armed.action });
      if (!alive.current) return;
      if (r.ok && r.wrote) {
        const spec = KEYS.find((k) => k.action === armed.action);
        setResolved((m) => ({ ...m, [row.id]: spec?.verb ?? 'done' }));
        setFlash(`${spec?.verb ?? 'done'} — ${row.file}`);
        disarm();
        setCursor((c) => Math.min(c + 1, rows.length - 1));
        void load();
      } else {
        setWellError(r.error ? `${r.refused ?? 'refused'} — ${r.error}` : 'the write was refused');
      }
    } catch (e) {
      if (alive.current) setWellError(e instanceof Error ? e.message : 'unreachable');
    } finally {
      if (alive.current) setWellBusy(false);
    }
  }, [armed, current, rows, wellBusy, wellError, disarm, load]);

  useEffect(() => {
    if (!flash) return undefined;
    const id = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(id);
  }, [flash]);

  /* -- keyboard ------------------------------------------------------ */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (armed) {
        if (e.key === 'Enter') {
          e.preventDefault();
          void confirm();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          disarm();
        }
        return; // armed swallows everything else — no navigating mid-confirm
      }

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        setCursor((c) => Math.min(c + 1, rows.length - 1));
        return;
      }
      if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        setCursor((c) => Math.max(c - 1, 0));
        return;
      }
      if (e.key === 'r') {
        e.preventDefault();
        void load();
        return;
      }
      if (e.key === 'm') {
        e.preventDefault();
        setShowAll((v) => !v);
        setCursor(0);
        return;
      }
      if (!current || resolved[current.id]) return;

      if (e.key === 'x') {
        e.preventDefault();
        setDeferred((s) => new Set(s).add(current.id));
        setFlash(`deferred — ${current.file} · nothing was written`);
        return;
      }
      const spec = KEYS.find((k) => k.key === e.key);
      if (spec && spec.kind === current.kind) {
        e.preventDefault();
        void arm(current, spec.action);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [armed, current, rows.length, resolved, arm, confirm, disarm, load]);

  /* -- render -------------------------------------------------------- */

  const counts = payload?.counts;

  let lastKind: Kind | null = null;

  return (
    <div className="page page--fill">
      <SectionHead
        numeral="VI"
        title="Ledger"
        meta={
          counts ? (
            <span>
              <span className="num">{counts.major}</span>
              <span className="faint"> need you · </span>
              <span className="num">{counts.total}</span>
              <span className="faint"> waiting · </span>
              <span className="num">{counts.doctrine}</span>
              <span className="faint"> doctrine · </span>
              <span className="num">{counts.wiki}</span>
              <span className="faint"> wiki · </span>
              <span className="num">{counts.inbox}</span>
              <span className="faint"> inbox</span>
            </span>
          ) : (
            <span className="faint">{err ?? 'reading the ledger…'}</span>
          )
        }
      />

      <div className="ig ldg-grid">
        {/* -- THE DOCKET -------------------------------------------- */}
        <section className="panel panel--fill ig-9 ldg-docket" aria-label="pending judgment">
          <div className="panel__head">
            <span className="eyebrow">The ledger — decided by the human</span>
            <span style={{ marginLeft: 'auto' }} className="eyebrow eyebrow--dim">
              {flash ? <span className="ldg-flash">{flash}</span> : `j k move · one key rules · ${rows.length} in the docket`}
            </span>
            <button
              className="btn"
              aria-pressed={showAll}
              onClick={() => {
                setShowAll((v) => !v);
                setCursor(0);
              }}
              title={showAll ? 'back to what needs you (m)' : `show the ${hiddenMinor} minor items too (m)`}
            >
              {showAll ? 'Majors only' : `Show all${hiddenMinor ? ` · ${hiddenMinor}` : ''}`}
            </button>
          </div>

          <div
            className="ldg-list"
            ref={listRef}
            role="listbox"
            aria-label="items awaiting judgment"
            aria-activedescendant={current ? `ldg-${current.id}` : undefined}
            tabIndex={0}
          >
            {err ? (
              <p className="stub">
                The ledger is unreachable — <span className="mono">{err}</span>. Nothing has been
                written, and nothing can be until the daemon answers.
              </p>
            ) : !payload ? (
              <p className="stub faint">reading Doctrine, Wiki and +Inbox…</p>
            ) : rows.length === 0 ? (
              <div className="ldg-empty">
                <p className="stub">
                  {hiddenMinor ? (
                    <>
                      Nothing <strong>major</strong> is waiting for you: no pending decision, no disputed
                      note, none of your own captures. <span className="num">{hiddenMinor}</span> minor
                      item{hiddenMinor === 1 ? '' : 's'} — assisted notes waiting to be used, digests,
                      harvest reports — sit behind <kbd className="ldg-kbd">m</kbd>, and none of them needs
                      a keystroke to be useful.
                    </>
                  ) : (
                    <>
                      Nothing is waiting for you. Every doctrine entry has been adopted or struck, every
                      wiki note is verified, and the inbox is clear.
                    </>
                  )}
                </p>
                {deferred.size > 0 ? (
                  <p className="stub faint">
                    <span className="num">{deferred.size}</span> deferred this session — they return
                    on reload, because deferring writes nothing.
                  </p>
                ) : null}
              </div>
            ) : (
              rows.map((row, i) => {
                const open = i === Math.min(cursor, rows.length - 1);
                const isArmedRow = armed?.id === row.id;
                const done = resolved[row.id];
                const head = lastKind !== row.kind ? row.kind : null;
                lastKind = row.kind;
                const kindCount =
                  row.kind === 'doctrine' ? counts?.doctrine : row.kind === 'wiki' ? counts?.wiki : counts?.inbox;

                return (
                  <div key={row.id}>
                    {head ? (
                      <div className="ldg-group">
                        <span className="eyebrow">{KIND_LABEL[head]}</span>
                        <span className="ldg-group__n num">{kindCount ?? 0}</span>
                      </div>
                    ) : null}

                    <article
                      id={`ldg-${row.id}`}
                      role="option"
                      aria-selected={open}
                      data-open={open ? 'true' : 'false'}
                      className={[
                        'ldg-card',
                        open ? 'ldg-card--open' : '',
                        isArmedRow ? 'ldg-card--armed' : '',
                        done ? 'ldg-card--done tick-in' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => {
                        if (!armed) setCursor(i);
                      }}
                    >
                      <header className="ldg-card__head">
                        <span className="ldg-card__caret" aria-hidden="true">
                          {open ? '▸' : ''}
                        </span>
                        <span className="ldg-card__title">{row.title}</span>
                        {done ? <span className="ldg-tag">{done}</span> : null}
                        <span className="ldg-card__where mono">
                          {row.file}
                          {row.doctrine ? <span className="faint"> · l.{row.doctrine.line}</span> : null}
                        </span>
                      </header>

                      {!open ? (
                        <p className="ldg-card__spine">{row.spine}</p>
                      ) : (
                        <div className="ldg-card__body">
                          {row.doctrine ? (
                            <>
                              <p className="ldg-card__decision">{row.doctrine.decision}</p>
                              {row.doctrine.why ? <p className="ldg-card__why">{row.doctrine.why}</p> : null}
                              <div className="ldg-card__meta">
                                <span className="metric__k">receipts</span>
                                <span className="num">{row.doctrine.receipts}</span>
                                <span className="ldg-card__sep">·</span>
                                <a className="link" href={row.obsidian}>
                                  open in Obsidian ↗
                                </a>
                              </div>
                            </>
                          ) : row.wiki ? (
                            <>
                              <p className="ldg-card__decision">
                                An assisted note becomes verified when it has been <em>used</em>, not when it
                                reads well. Verifying stamps <span className="mono">verified: true</span> into
                                its frontmatter and changes nothing else in the file.
                              </p>
                              <div className="ldg-card__meta">
                                <span className="metric__k">folder</span>
                                <span className="mono">{row.wiki.folder}</span>
                                <span className="ldg-card__sep">·</span>
                                <span className="metric__k">provenance</span>
                                <span className="mono">{row.wiki.provenance || DASH}</span>
                                <span className="ldg-card__sep">·</span>
                                <span className="metric__k">updated</span>
                                <span className="mono">{row.wiki.updated || relativeTime(row.wiki.mtime)}</span>
                                <span className="ldg-card__sep">·</span>
                                <a className="link" href={row.obsidian}>
                                  open in Obsidian ↗
                                </a>
                              </div>
                            </>
                          ) : row.inbox ? (
                            <>
                              <p className="ldg-card__decision">{row.inbox.heading || 'No heading in this drop.'}</p>
                              <div className="ldg-card__meta">
                                <span className="metric__k">provenance</span>
                                <span className="mono">{row.inbox.provenance || DASH}</span>
                                <span className="ldg-card__sep">·</span>
                                <span className="metric__k">age</span>
                                <span className="mono">{relativeTime(row.inbox.mtime)}</span>
                                <span className="ldg-card__sep">·</span>
                                <span className="num">{row.inbox.bytes}</span>
                                <span className="faint"> bytes</span>
                                <span className="ldg-card__sep">·</span>
                                <a className="link" href={row.obsidian}>
                                  open in Obsidian ↗
                                </a>
                              </div>
                            </>
                          ) : null}

                          {isArmedRow ? (
                            <DiffWell diff={diff} action={armed.action} busy={wellBusy} error={wellError} />
                          ) : done ? (
                            <p className="ldg-card__resolved faint">
                              {done} · the receipt is in <span className="mono">99-Meta/logs/ledger.log</span>
                            </p>
                          ) : (
                            <div className="ldg-card__acts">
                              {KEYS.filter((k) => k.kind === row.kind).map((k) => (
                                <button
                                  className="btn ldg-act"
                                  key={k.action}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void arm(row, k.action);
                                  }}
                                >
                                  <kbd className="ldg-kbd">{k.key}</kbd>
                                  {k.label}
                                </button>
                              ))}
                              <button
                                className="btn ldg-act"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeferred((s) => new Set(s).add(row.id));
                                }}
                              >
                                <kbd className="ldg-kbd">x</kbd>
                                defer
                              </button>
                              <span className="ldg-card__spacer" />
                              <span className="faint">every action shows the exact diff first</span>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* -- THE RAIL ---------------------------------------------- */}
        <div className="rail ig-3 ldg-rail">
          <div className="rail__block">
            <span className="eyebrow">Keys — and what each one writes</span>
            <dl className="ldg-keys">
              <dt>
                <kbd className="ldg-kbd">j</kbd>
                <kbd className="ldg-kbd">k</kbd>
              </dt>
              <dd className="faint">move the cursor</dd>
              {KEYS.map((k) => (
                <div className="ldg-keys__row" key={k.action}>
                  <dt>
                    <kbd className="ldg-kbd">{k.key}</kbd>
                  </dt>
                  <dd>
                    {k.label} <span className="mono ldg-keys__writes">{k.writes}</span>
                  </dd>
                </div>
              ))}
              <div className="ldg-keys__row">
                <dt>
                  <kbd className="ldg-kbd">x</kbd>
                </dt>
                <dd>
                  defer <span className="faint">— client-side only, writes nothing</span>
                </dd>
              </div>
              <div className="ldg-keys__row">
                <dt>
                  <kbd className="ldg-kbd ldg-kbd--go">↵</kbd>
                </dt>
                <dd>confirm the diff on screen</dd>
              </div>
              <div className="ldg-keys__row">
                <dt>
                  <kbd className="ldg-kbd">esc</kbd>
                </dt>
                <dd>cancel</dd>
              </div>
              <div className="ldg-keys__row">
                <dt>
                  <kbd className="ldg-kbd">r</kbd>
                </dt>
                <dd className="faint">re-read the vault</dd>
              </div>
              <div className="ldg-keys__row">
                <dt>
                  <kbd className="ldg-kbd">m</kbd>
                </dt>
                <dd className="faint">majors only ⇄ everything</dd>
              </div>
            </dl>
            <p className="ldg-note faint">
              <strong>Major</strong> = a pending doctrine decision, a wiki note a session disputed, or a
              drop in your own words (a transcription). Everything else waits without
              needing you.
            </p>
          </div>

          <div className="rail__block">
            <span className="eyebrow">Receipts</span>
            {payload?.log.present ? (
              <ul className="ldg-receipts">
                {payload.log.recent.slice(0, 5).map((r, i) => (
                  <li key={`${r.at}-${i}`}>
                    <span className="mono ldg-receipts__act">{r.action}</span>
                    <span className="ldg-receipts__file">{r.file}</span>
                    <span className="faint">{relativeTime(r.at)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="stub faint">
                No action taken yet. Every one that is appends a line to{' '}
                <span className="mono">99-Meta/logs/ledger.log</span>, and an action whose receipt
                cannot be written is refused.
              </p>
            )}
          </div>

          {payload ? (
            <div className="rail__block">
              <span className="eyebrow">Not in this queue</span>
              <p className="ldg-note faint">
                <span className="num">{payload.wiki.excluded.sessionRecords}</span> session records
                and <span className="num">{payload.wiki.excluded.unstamped}</span> unstamped notes
                are held back — the bridge rewrites the first on every poll, and the second carry no{' '}
                <span className="mono">verified:</span> key for the edit to touch.
              </p>
            </div>
          ) : null}
        </div>

        {/* -- THE COUNTERS ------------------------------------------ */}
        <Panel
          span={12}
          label="Instruments — derived, display only"
          right={<span className="eyebrow eyebrow--dim">no new tracking · every counter names its artifact</span>}
          bodyless
        >
          <div className="ldg-counters">
            {(inst?.counters ?? []).map((c) => (
              <span
                className={c.present === false ? 'metric ldg-counter ldg-counter--absent' : 'metric ldg-counter'}
                key={c.id}
                title={c.source}
              >
                <span className="metric__k">{c.k}</span>
                <span className={c.v === null ? 'metric__v metric__v--none' : 'metric__v'}>
                  {c.v === null ? 'no source' : c.v}
                  {c.of !== undefined ? <span className="ldg-counter__of">/{c.of}</span> : null}
                  {c.unit ? <span className="ldg-counter__unit"> {c.unit}</span> : null}
                </span>
                <span className="ldg-counter__src faint">{c.note ?? c.source}</span>
              </span>
            ))}
            {!inst ? <span className="faint">reading the artifacts…</span> : null}
          </div>
        </Panel>
      </div>
    </div>
  );
}
