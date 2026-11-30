import type { ReactNode } from 'react';

/**
 * The roman-numeral section header:   I. — TERMINALS
 *
 * Emphasis numeral and display title, both Cormorant at 28px or more and 16px
 * apart, over a lit rule. The styles are `.section-head` in theme.css.
 */
export function SectionHead({
  numeral,
  title,
  meta,
}: {
  numeral: string;
  title: string;
  meta?: ReactNode;
}) {
  return (
    <header className="section-head">
      <span className="section-head__numeral">{numeral}.</span>
      <span className="section-head__rule">—</span>
      <h1 className="section-head__title">{title}</h1>
      {meta ? <span className="section-head__meta">{meta}</span> : null}
    </header>
  );
}
