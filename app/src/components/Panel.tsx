import type { ReactNode } from 'react';

/**
 * A region of black glass with a labelled head.
 *
 * `label` renders as a faint `.eyebrow`. Emphasis is opt-in: pass `emphasis` on
 * the panel whose subject is the point of the page, and no more than one or
 * two per page take it.
 *
 * `span` is how many of the instrument grid's twelve columns the panel takes
 * when it is a direct child of `.ig`. It is a number rather than a class
 * string so a page cannot quietly invent a span the grid has no rule for;
 * `shell.css` collapses 1–12 responsively and nothing else needs to know.
 */
export function Panel({
  label,
  right,
  children,
  span,
  live = false,
  bodyless = false,
  emphasis = false,
}: {
  label: string;
  right?: ReactNode;
  children: ReactNode;
  span?: number;
  /** Light the left edge (`.panel--live`): the subject is happening now. */
  live?: boolean;
  bodyless?: boolean;
  /** Opt into the emphasis eyebrow. One or two per page — never a whole grid. */
  emphasis?: boolean;
}) {
  const cls = ['panel', span ? `ig-${span}` : '', live ? 'panel--live' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <section className={cls}>
      <div className="panel__head">
        <span className={emphasis ? 'eyebrow eyebrow--gold' : 'eyebrow'}>{label}</span>
        {right ? <span style={{ marginLeft: 'auto' }}>{right}</span> : null}
      </div>
      {bodyless ? children : <div className="panel__body">{children}</div>}
    </section>
  );
}
