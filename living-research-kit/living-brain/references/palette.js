/* Two hues in, fourteen tokens out.
 *
 *     node palette.js 190 12            // library hue, capability hue (degrees)
 *     node palette.js teal coral
 *
 * §0 asks the owner for two colours and §10 then hands them a fourteen-token
 * contract. This closes that gap: name two hues, get a palette that satisfies
 * the contract and passes its own contrast check.
 *
 * Importable too:  import { palette, NAMED } from './palette.js'
 */

export const NAMED = {
  red: 2, coral: 12, orange: 26, amber: 42, gold: 46, yellow: 54, lime: 84,
  green: 140, emerald: 158, teal: 178, cyan: 190, sky: 205, blue: 222,
  indigo: 250, violet: 272, purple: 288, magenta: 318, pink: 336, white: null,
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* HSL -> sRGB hex. Saturation and lightness in 0..1. */
function hex(h, s, l) {
  if (h === null) {                                  // achromatic ("white")
    const v = Math.round(clamp(l, 0, 1) * 255);
    return '#' + [v, v, v].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
}

const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export function luminance(h) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/* An alpha is only meaningful against a known luminance.
 *
 * The reference derived values -- "unformed growth .16", "arbor .085" -- were
 * calibrated against a bright blue --wire-dim. Swap the library hue for teal and
 * the natural --wire-dim is near-black, so .16 of it is invisible: on one real
 * build the dendrites vanished on every body under r~35, and the documented fix
 * (soften the bloom gradient) was treating the wrong cause entirely.
 *
 * So derive the alpha from the colour rather than hard-coding it. Dim hues get
 * more of it, and the floor is set by what actually shows on the ground.
 */
export function alphaFor(colour, ground, base) {
  const rel = contrast(colour, ground);              // 1 = invisible
  return +clamp(base * clamp(2.6 / Math.max(rel, 1.02), 0.85, 3.4), base, base * 3.4).toFixed(3);
}

export function palette(libHue, capHue, opts = {}) {
  const L = typeof libHue === 'string' ? NAMED[libHue.toLowerCase()] : libHue;
  const C = typeof capHue === 'string' ? NAMED[capHue.toLowerCase()] : capHue;
  if (L === undefined || C === undefined) throw new Error('unknown hue name');
  const light = !!opts.light;
  const sat = opts.sat ?? 0.68;

  const ground = opts.ground ?? (light ? '#f6f4ee' : hex(L, 0.34, 0.028));
  const t = {
    '--ground': ground,
    '--body-core-hi': hex(L, 0.22, light ? 0.30 : 0.95),
    '--body-core-mid': hex(L, 0.42, light ? 0.40 : 0.85),
    '--body-core-lo': hex(L, 0.55, light ? 0.48 : 0.72),
    '--body-glow': hex(L, sat, light ? 0.55 : 0.53),
    '--wire': hex(L, sat, light ? 0.48 : 0.53),
    '--wire-dim': hex(L, sat * 0.92, light ? 0.62 : 0.34),
    '--signal': hex(L, 0.60, light ? 0.52 : 0.76),
    '--signal-hot': hex(L, 0.50, light ? 0.42 : 0.86),
    '--spark': hex(L, 0.16, light ? 0.24 : 0.93),
    '--accent': hex(C, 0.72, light ? 0.46 : 0.62),
    '--accent-dim': hex(C, 0.40, light ? 0.70 : 0.33),
    '--text': hex(L, 0.34, light ? 0.22 : 0.82),
    '--text-sub': hex(L, 0.30, light ? 0.46 : 0.50),
  };

  /* Rule 1: the accent must be a different FAMILY, not a lighter shade. Under
   * ~55 degrees apart it reads as "more important wires" rather than as a
   * different kind of thing. */
  const sep = L === null || C === null ? 180 : Math.min(Math.abs(L - C), 360 - Math.abs(L - C));

  const derived = {
    strand: [0.26, 0.17, 0.11],
    arbor: alphaFor(t['--wire-dim'], t['--ground'], 0.085),
    unformed: alphaFor(t['--wire-dim'], t['--ground'], 0.16),
    coreRadius: 'r * 0.17 + 2.5',
    bloomRadius: 'r * 1.85',
  };

  const audit = {
    'text on ground': +contrast(t['--text'], t['--ground']).toFixed(2),
    'text-sub on ground': +contrast(t['--text-sub'], t['--ground']).toFixed(2),
    'accent on ground': +contrast(t['--accent'], t['--ground']).toFixed(2),
    'hue separation': sep,
  };
  const warn = [];
  if (audit['text on ground'] < 12) warn.push('--text on --ground is under 12:1 — lift its lightness');
  if (audit['accent on ground'] < 3) warn.push('--accent on --ground is under 3:1 — it will vanish as a small mark');
  if (sep < 55) warn.push(`the two hues are ${sep}° apart — the accent will read as a shade, not a family`);
  if (derived.unformed > 0.16 * 2.4) warn.push('--wire-dim is very dark on this ground; dendrite alpha was raised a long way, check a small body');

  return { tokens: t, derived, audit, warn };
}

export const css = (p) =>
  ':root {\n' + Object.entries(p.tokens).map(([k, v]) => `  ${k}: ${v};`).join('\n') + '\n}';

/* pathToFileURL, not string surgery: on Windows import.meta.url is
   file:///C:/... with three slashes and a hand-built comparison silently fails,
   so the CLI does nothing and prints nothing. */
const isMain = process.argv[1] &&
  import.meta.url === (await import('url')).pathToFileURL(process.argv[1]).href;
if (isMain) {
  const [a = 'teal', b = 'coral'] = process.argv.slice(2);
  const p = palette(isNaN(+a) ? a : +a, isNaN(+b) ? b : +b,
                    { light: process.argv.includes('--light') });
  console.log(css(p));
  console.log('\n/* derived */');
  for (const [k, v] of Object.entries(p.derived)) console.log(`   ${k.padEnd(14)} ${v}`);
  console.log('\n/* contrast */');
  for (const [k, v] of Object.entries(p.audit)) console.log(`   ${k.padEnd(20)} ${v}`);
  if (p.warn.length) { console.log(''); for (const w of p.warn) console.log('   warn: ' + w); }
}
