/** Small formatters. All of them prefer an em dash to a guess. */

export const DASH = '—';

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return DASH;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return DASH;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 10) return 'now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m}m ${rest}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function bytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export const groupDigits = (n: number) => n.toLocaleString('en-GB');

export function usd(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  // Thousands separators: an all-time counterfactual can run to five figures,
  // and $12345.67 is a smear where $12,345.67 is a reading.
  const digits = n < 1 ? 3 : 2;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/* -- for the token panels -------------------------------------------------- */

/**
 * Token counts run to ten figures, and a ten-digit number in a table column is
 * a smear rather than a reading. Three significant figures and
 * a magnitude letter is what an instrument shows.
 */
export function compactNumber(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  const abs = Math.abs(n);
  if (abs < 1000) return String(Math.round(n));
  for (const [limit, suffix] of [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ] as const) {
    if (abs >= limit) {
      const v = n / limit;
      return `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(Math.abs(v) >= 10 ? 1 : 2)}${suffix}`;
    }
  }
  return String(Math.round(n));
}

/** A percentage as an instrument shows it: one decimal, never a bare float. */
export function percent(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DASH;
  return n >= 100 ? '100' : n.toFixed(1);
}

/** Time until an epoch-seconds reset, as "3h 12m". A past reset reads "due". */
export function until(epochSeconds: number | null | undefined, now = Date.now()): string {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return DASH;
  const ms = epochSeconds * 1000 - now;
  if (ms <= 0) return 'due';
  return duration(ms);
}

/** The last two path segments — enough to recognise a project, short enough to fit. */
export function shortPath(p: string | null | undefined): string {
  if (!p) return DASH;
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join('/')}`;
}
