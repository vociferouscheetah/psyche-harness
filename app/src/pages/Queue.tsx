import { useEffect, useRef, useState } from 'react';
import { SectionHead } from '../components/SectionHead';
import { Panel } from '../components/Panel';
import { getQueue, type QueuePayload, type QueueRun } from '../lib/api';
import { duration, relativeTime, shortPath, usd, DASH } from '../lib/format';

/**
 * III. — QUEUE  (Nocturne)
 *
 * **This page is a readout, and it has no buttons.** Not because buttons were
 * hard: because the queue is disarmed, and the two things that would arm it —
 * installing `dcg` and registering the scheduled task — are steps a person
 * takes at a shell, per `queue/ARM.md`. An app that could arm itself would make
 * the disarmed state a suggestion.
 *
 * So the loudest thing here is the state itself: an emphasis eyebrow on black,
 * the word set in Cormorant at display size, and beside it the two
 * prerequisites with the exact probe that decided each one. Nothing is inferred
 * and nothing is aspirational — `dcg` is on PATH or it is not.
 */

const POLL_MS = 15_000;

/* ------------------------------------------------------------ the state --- */

/**
 * ARMING STATUS — five columns of the twelve.
 *
 * The state and its prerequisites are two different readings — *what the
 * queue is* and *what would have to be true to change it* — so each gets its
 * own instrument and they sit side by side.
 */
function ArmPanel({ payload }: { payload: QueuePayload | null }) {
  const armed = Boolean(payload?.armed);

  return (
    <section className={armed ? 'arm arm--armed ig-5' : 'arm ig-5'}>
      <div className="arm__head">
        {/* The page's one emphasis eyebrow: the arming state is the fact this
            page exists to show. */}
        <span className="eyebrow eyebrow--gold">Nocturne · arming status</span>
        <span className="arm__probe faint">
          {payload ? shortPath(payload.dir) : 'reading…'}
        </span>
      </div>

      <div className="arm__body">
        <div className="arm__state">
          {/* `.display--quiet`: DISARMED is prose about this machine, not an
              instrument label, so it is --text with no glow. The emphasis
              channel is the eyebrow above it and the unmet pips beside it —
              never the word itself. */}
          <span className="arm__word display--quiet">{armed ? 'ARMED' : 'DISARMED'}</span>
          <span className="arm__sub">
            {armed
              ? 'the queue polls and executes on schedule.'
              : 'nothing in this queue runs unattended. runner.ps1 refuses; there is no override switch.'}
          </span>
        </div>
      </div>

      <div className="arm__foot">
        <span className="faint">checklist</span>{' '}
        <span className="mono">{payload?.docs?.arm ?? 'queue/ARM.md'}</span>
        <span className="arm__foot-sep">·</span>
        <span className="faint">the registration command in it is commented on purpose</span>
      </div>
    </section>
  );
}

/** PREREQUISITES — the other seven columns. Each row carries its own probe. */
function PrereqPanel({ payload }: { payload: QueuePayload | null }) {
  const armed = Boolean(payload?.armed);
  const prereqs = payload?.prerequisites ?? [];
  const met = prereqs.filter((p) => p.met).length;

  return (
    <section className={armed ? 'arm arm--armed ig-7' : 'arm ig-7'}>
      <div className="arm__head">
        <span className="eyebrow">Prerequisites</span>
        <span className="arm__probe faint">
          {prereqs.length ? (
            <>
              <span className="num">{met}</span> of <span className="num">{prereqs.length}</span> met
            </>
          ) : (
            'probing this machine…'
          )}
        </span>
      </div>

      <ol className="arm__prereqs">
        {prereqs.length === 0
          ? [1, 2].map((i) => (
              <li className="arm__prereq" key={i}>
                <span className="pip pip--idle" />
                <span className="arm__label faint">reading…</span>
              </li>
            ))
          : prereqs.map((p, i) => (
              <li className={p.met ? 'arm__prereq is-met' : 'arm__prereq'} key={p.id}>
                <span className={p.met ? 'pip' : 'pip pip--warn'} />
                <span className="arm__ord">{i + 1}</span>
                <span className="arm__label">{p.label}</span>
                <span className="arm__detail">{p.detail}</span>
                <span className="arm__why">{p.why}</span>
              </li>
            ))}
      </ol>
    </section>
  );
}

/* ---------------------------------------------------------------- rows ----- */

function statusClass(status: string) {
  if (status === 'ok') return 'tag tag--ok';
  if (status === 'timeout' || status === 'failed' || status === 'aborted') return 'tag tag--bad';
  return 'tag';
}

function RunRow({ run }: { run: QueueRun }) {
  return (
    <div className="rowlist__row">
      <span className={statusClass(run.status)}>{run.status}</span>
      <span className="rowlist__name">{run.job}</span>
      <span className="rowlist__path">
        {run.day} · {run.occurrence ?? DASH}
        {run.forced ? ' · forced' : ''}
      </span>
      <span className="rowlist__right">
        <span className="faint">{run.model ?? DASH}</span>
        <span className="num">{run.numTurns ?? DASH}</span>
        <span className="num">{run.costUsd !== null ? usd(run.costUsd) : DASH}</span>
        <span className="num">{run.durationMs !== null ? duration(run.durationMs) : DASH}</span>
        <span className="faint">{relativeTime(run.finishedAt ?? run.writtenAt ?? null)}</span>
      </span>
    </div>
  );
}

/* ---------------------------------------------------------------- page ----- */

/**
 * The last board this tab drew, kept OUTSIDE the component.
 *
 * Leaving a tab unmounts it, so starting from `null` would paint an empty queue
 * until the fetch returned — for good, if the daemon happened to be restarting.
 * The queue is a minute-scale thing; the copy from thirty seconds ago is worth
 * drawing immediately and correcting behind.
 */
let lastQueue: QueuePayload | null = null;

export default function Queue() {
  const [payload, setPayload] = useState<QueuePayload | null>(lastQueue);
  const [err, setErr] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const tick = async () => {
      try {
        const next = await getQueue();
        lastQueue = next;
        if (!alive.current) return;
        setPayload(next);
        setErr(null);
      } catch (e) {
        if (alive.current) setErr(e instanceof Error ? e.message : 'unreachable');
      }
    };
    void tick();
    const id = setInterval(() => void tick(), POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(id);
    };
  }, []);

  const jobs = payload?.jobs ?? [];
  const presets = payload?.presets ?? [];
  const runs = payload?.runs ?? [];

  return (
    <div className="page page--flow">
      <SectionHead
        numeral="III"
        title="Queue"
        meta={
          payload ? (
            <span>
              <span className="num">{payload.counts.jobs}</span>
              <span className="faint"> jobs · </span>
              <span className="num">{payload.counts.refused}</span>
              <span className="faint"> refused · </span>
              <span className="num">{payload.counts.runs}</span>
              <span className="faint"> runs</span>
            </span>
          ) : (
            <span className="faint">{err ?? 'reading the queue…'}</span>
          )
        }
      />

      {/* The twelve-column instrument grid: the state and its checklist sit
          side by side, and jobs and runs share a row. */}
      <div className="ig queue">
        <ArmPanel payload={payload} />
        <PrereqPanel payload={payload} />

        {/* -- jobs ---------------------------------------------------- */}
        <Panel
          span={6}
          label="Jobs"
          right={<span className="eyebrow eyebrow--dim">queue/jobs/*.md · read-only</span>}
          bodyless
        >
          {jobs.length === 0 ? (
            <div className="queue__empty">
              <p className="stub">
                No job files. A job is one markdown file in <strong>queue/jobs/</strong> —
                frontmatter (<span className="mono">name · schedule · model · terminal_condition</span>)
                and a prompt body. Copy a preset below to start one; the spec is{' '}
                <span className="mono">queue/JOBS.md</span>.
              </p>
            </div>
          ) : (
            <div className="rowlist">
              {jobs.map((j) => (
                <div className="rowlist__row" key={j.file}>
                  <span
                    className={j.valid && j.enabled ? 'pip' : j.valid ? 'pip pip--idle' : 'pip pip--warn'}
                  />
                  <span className="rowlist__name">{j.name}</span>
                  <span className="rowlist__path">
                    {j.valid ? (
                      <>
                        {j.schedule} · {j.model}
                        {j.mcp ? ' · mcp' : ''} · {j.maxTurns} turns / {j.timeoutMinutes}m
                      </>
                    ) : (
                      <span className="queue__refusals">
                        refused: {j.refusals.join(', ')}
                      </span>
                    )}
                  </span>
                  <span className="rowlist__right">
                    {!j.enabled ? <span className="tag">parked</span> : null}
                    <span className="faint">
                      {j.nextOccurrence
                        ? new Date(j.nextOccurrence).toLocaleString('en-GB', { hour12: false })
                        : j.scheduleKind === 'manual'
                          ? 'manual'
                          : DASH}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* -- runs ---------------------------------------------------- */}
        <Panel
          span={6}
          label="Runs"
          right={<span className="eyebrow eyebrow--dim">queue/runs/&lt;date&gt;/ · one receipt per occurrence</span>}
          bodyless
        >
          {runs.length === 0 ? (
            <div className="queue__empty">
              <p className="stub">
                Nothing has run. A receipt appears here only after{' '}
                <strong>queue/runner.ps1</strong> actually executed a job — which cannot
                happen while the queue is disarmed.
              </p>
            </div>
          ) : (
            <div className="rowlist">
              {runs.map((r) => (
                <RunRow run={r} key={`${r.day}/${r.file}`} />
              ))}
            </div>
          )}
        </Panel>

        {/* -- presets ------------------------------------------------- */}
        <Panel
          span={12}
          label="Presets"
          right={<span className="eyebrow eyebrow--dim">templates · not scheduled</span>}
          bodyless
        >
          <div className="preset-list">
            {presets.length === 0 ? (
              <p className="stub">No presets found in queue/presets/.</p>
            ) : (
              presets.map((p) => (
                <article className="preset" key={p.file}>
                  <header className="preset__head">
                    <span className="preset__name">{p.name}</span>
                    <span className="tag">{p.model}</span>
                    <span className="faint">{p.schedule}</span>
                    <span className="preset__file faint">{p.file}</span>
                  </header>
                  <p className="preset__summary">{p.summary}</p>
                  <p className="preset__term">
                    <span className="eyebrow">terminal condition</span>
                    <span>{p.terminalCondition}</span>
                  </p>
                </article>
              ))
            )}
          </div>
        </Panel>

        {/* -- the rules ----------------------------------------------- */}
        <Panel span={12} label="How it runs">
          <dl className="kv">
            <dt>a job</dt>
            <dd>
              one markdown file in <span className="mono">queue/jobs/</span> — frontmatter plus a
              prompt body. Version-controlled, readable at 3am, no tooling required.
            </dd>
            <dt>terminal cond.</dt>
            <dd>
              required. A job without one is <strong>refused at parse time</strong>, and the
              condition is appended to the prompt so it reaches the agent.
            </dd>
            <dt>schedules</dt>
            <dd>
              <span className="mono">manual · hourly :MM · daily HH:MM · weekdays HH:MM · weekly Day HH:MM</span>
            </dd>
            <dt>idempotence</dt>
            <dd>
              one receipt per occurrence. A 15-minute poll fires a 03:00 job once; delete the
              receipt to re-run that night.
            </dd>
            <dt>results</dt>
            <dd>
              <span className="mono">queue/runs/&lt;date&gt;/</span> — a log you can delete. Knowledge
              goes to the vault, written by the agent because its prompt said so.
            </dd>
            <dt>arming</dt>
            <dd>
              <span className="mono">queue/ARM.md</span>. This page cannot do it, and no API route can.
            </dd>
          </dl>
          {payload?.warnings?.length ? (
            <>
              <hr className="hr" />
              <ul className="queue__warnings">
                {payload.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
