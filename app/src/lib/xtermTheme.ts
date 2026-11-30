import type { ITheme } from '@xterm/xterm';

/**
 * THE PALETTE CLAMP.
 *
 * An agent CLI emits the full 16-colour ANSI set. Passed through untouched it
 * would drag a rainbow across a monochrome instrument, so every ANSI slot is
 * remapped onto the theme's text ladder: hue is discarded, EMPHASIS is kept as
 * brightness. (`sgrClamp.js` is the other half: it folds truecolor and
 * 256-colour output into these 16 slots before xterm parses it.)
 *
 * xterm takes colour strings and cannot read CSS custom properties, so
 * `xtermTheme()` reads the live tokens named in SLOT_TOKEN; the literals below
 * are only the fallback for when a token cannot be read, and each names its token.
 */
const EXT_ANSI: string[] = [];
EXT_ANSI[22 - 16] = '#5a5a5a'; // addition wash — accent at ember strength
EXT_ANSI[52 - 16] = '#474747'; // removal wash — gold at ember strength

export const XTERM_THEME: ITheme = {
  background: '#000000', // --ground
  foreground: '#e8e8e8', // --phos-text
  cursor: '#ffffff', // --phos-core lifted toward white: the brightest thing on the glass
  cursorAccent: '#000000', // --ground
  selectionBackground: '#ffffff', // --phos-core: inverse video, as a CRT selected
  selectionForeground: '#000000', // --ground
  black: '#000000', // --chrome-0
  brightBlack: '#8c8c8c', // --phos-faint: rules, borders and dim titles land here
  // red / yellow — the "look at this" channel, as brightness
  red: '#ffffff', // --phos-core
  brightRed: '#ffffff',
  yellow: '#ffffff',
  brightYellow: '#ffffff',
  // green / blue / cyan — the "information" channel
  green: '#e8e8e8', // --phos-text
  brightGreen: '#ffffff', // --phos-core
  blue: '#e8e8e8',
  brightBlue: '#ffffff',
  cyan: '#e8e8e8',
  brightCyan: '#ffffff',
  // magenta — decorative, so it recedes
  magenta: '#b4b4b4', // --text-dim
  brightMagenta: '#e8e8e8', // --phos-text
  // diff washes: sgrClamp routes dark green/red BACKGROUNDS to indices 22 and 52
  extendedAnsi: EXT_ANSI,
  // white is secondary text; brightWhite is BODY (agents paint primary text in near-white)
  white: '#b4b4b4', // --text-dim
  brightWhite: '#e8e8e8', // --phos-text
};

/** A focused pane spends its emphasis in size and nothing else: same table. */
export const XTERM_THEME_FOCUS: ITheme = { ...XTERM_THEME };

/** Which token each slot follows. The table above is the fallback for every one. */
const SLOT_TOKEN: Record<string, string> = {
  background: '--ground',
  foreground: '--phos-text',
  cursorAccent: '--ground',
  selectionBackground: '--phos-core',
  selectionForeground: '--ground',
  black: '--chrome-0',
  brightBlack: '--phos-faint',
  red: '--phos-core',
  brightRed: '--phos-core',
  yellow: '--phos-core',
  brightYellow: '--phos-core',
  green: '--phos-text',
  brightGreen: '--phos-core',
  blue: '--phos-text',
  brightBlue: '--phos-core',
  cyan: '--phos-text',
  brightCyan: '--phos-core',
  magenta: '--text-dim',
  brightMagenta: '--phos-text',
  white: '--text-dim',
  brightWhite: '--phos-text',
};

const readVar = (cs: CSSStyleDeclaration, token: string) => cs.getPropertyValue(token).trim();

type Rgb = [number, number, number];
const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const hex = (c: Rgb) => `#${c.map((n) => clamp255(n).toString(16).padStart(2, '0')).join('')}`;
/** Straight sRGB mix: predictable, and what the hand-tuned ladders approximate. */
const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
  [0, 1, 2].map((i) => clamp255(a[i] + (b[i] - a[i]) * Math.max(0, Math.min(1, t)))) as Rgb;

/** '#rrggbb' | '#rgb' | 'r, g, b' | 'rgb(r g b)' -> [r, g, b], or null if unreadable. */
function parseColour(input: string): Rgb | null {
  const s = input.trim();
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (m) {
    const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const nums = s.match(/\d+(\.\d+)?/g);
  return nums && nums.length >= 3 ? (nums.slice(0, 3).map((n) => clamp255(Number(n))) as Rgb) : null;
}

/**
 * The xterm theme for the live tokens. Falls back to the literal table whenever
 * a token cannot be read (SSR, a detached document, a malformed value), so the
 * glass is never unstyled.
 */
export function xtermTheme(focused = false): ITheme {
  const base = focused ? XTERM_THEME_FOCUS : XTERM_THEME;
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return base;

  const cs = getComputedStyle(document.documentElement);
  const out: Record<string, unknown> = { ...base };
  for (const [slot, token] of Object.entries(SLOT_TOKEN)) {
    const v = readVar(cs, token);
    if (v) out[slot] = v;
  }

  /* Three slots are DERIVED: the cursor lamp is the hottest rung lifted toward
     white, and the two diff washes are the accent and the gold at ember
     strength, dark enough to sit under text. */
  const core = parseColour(readVar(cs, '--phos-core'));
  const ground = parseColour(readVar(cs, '--ground'));
  const accent = parseColour(readVar(cs, '--accent-fill')) ?? parseColour(readVar(cs, '--accent-rgb'));
  const gold = parseColour(readVar(cs, '--gold'));
  if (core) out.cursor = hex(mix(core, [255, 255, 255], 0.46));
  if (accent && ground && gold) {
    const ext: string[] = [];
    ext[22 - 16] = hex(mix(accent, ground, 0.57)); // addition wash
    ext[52 - 16] = hex(mix(gold, ground, 0.7)); // removal wash
    out.extendedAnsi = ext;
  }
  return out as ITheme;
}

/* -- size ------------------------------------------------------------------
   The truth about terminal size lives in `theme.css` as `--term-size` /
   `--term-size-focus` / `--term-leading`. xterm needs numbers, so these mirror
   the tokens and are used ONLY when the custom property cannot be read. */
export const TERM_SIZE = 18; // mirrors --term-size
export const TERM_SIZE_FOCUS = 20; // mirrors --term-size-focus
export const TERM_LEADING = 1.45; // mirrors --term-leading

/** Per-pane size control range. A step is one pixel. */
export const TERM_SIZE_MIN = 10;
export const TERM_SIZE_MAX = 30;

function readTokenPx(name: string, fallback: number): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) && px > 0 ? px : fallback;
}

/** The size a pane starts at before the human's own adjustment is applied. */
export function termBaseSize(focused: boolean): number {
  return focused
    ? readTokenPx('--term-size-focus', TERM_SIZE_FOCUS)
    : readTokenPx('--term-size', TERM_SIZE);
}

export const clampTermSize = (px: number) =>
  Math.min(TERM_SIZE_MAX, Math.max(TERM_SIZE_MIN, Math.round(px)));

export const TERM_FONT = "'IBM Plex Mono', ui-monospace, Consolas, monospace";

/* -- THE LEADING TRAP ------------------------------------------------------
   xterm's `lineHeight` is not a CSS line-height. Its cell height is

       floor(ceil(charSize.height * dpr) * lineHeight)          (DomRenderer)

   where `charSize.height` is the font's own line box (ascent + descent), not
   the font size: IBM Plex Mono measures 1.278em at 18px. Handing xterm 1.45
   directly asks for an effective leading near 1.9 and a third fewer rows, and
   rows are what an agent's status block and input box need. So the font's
   natural ratio is MEASURED at the size in use and divided out. */
const ratioCache = new Map<number, number>();

/** The font's natural line box as a multiple of its size, at `px`. */
function naturalLineRatio(px: number): number {
  const hit = ratioCache.get(px);
  if (hit !== undefined) return hit;
  let ratio = 1.32; // a safe monospace average if measurement is unavailable
  try {
    const ctx = new OffscreenCanvas(8, 8).getContext('2d');
    if (ctx) {
      ctx.font = `${px}px ${TERM_FONT}`;
      const m = ctx.measureText('W');
      const box = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
      if (Number.isFinite(box) && box > 0) ratio = box / px;
    }
  } catch {
    /* no OffscreenCanvas / no font metrics — the default above is honest */
  }
  ratio = Math.min(1.8, Math.max(1.0, ratio));
  ratioCache.set(px, ratio);
  return ratio;
}

/**
 * The `lineHeight` to hand xterm so the cell comes out at TERM_LEADING x the
 * font size. Never below 1.0 — xterm clips glyphs against their own ascent
 * under that, and a clipped descender is worse than a tight line.
 */
export function xtermLineHeight(fontSizePx: number): number {
  return Math.max(1, Number((TERM_LEADING / naturalLineRatio(fontSizePx)).toFixed(3)));
}

/** Dropped when the webfont finishes loading — the metrics change under us. */
export function forgetLineRatios(): void {
  ratioCache.clear();
}

export const XTERM_OPTIONS = {
  theme: XTERM_THEME,
  fontFamily: TERM_FONT,
  fontSize: TERM_SIZE,
  // 500 rather than 400: a hairline mono on black reads as a wire.
  fontWeight: 500 as const,
  fontWeightBold: 600 as const,
  lineHeight: xtermLineHeight(TERM_SIZE),
  letterSpacing: 0,
  cursorBlink: true,
  cursorStyle: 'block' as const,
  cursorWidth: 1,
  scrollback: 8000,
  allowProposedApi: true,
  drawBoldTextInBrightColors: true,
  macOptionIsMeta: false,
  convertEol: false,
  smoothScrollDuration: 0,
  /* A wheel notch moves three lines, as it does in Windows Terminal. */
  scrollSensitivity: 3,
  fastScrollSensitivity: 10,
};
