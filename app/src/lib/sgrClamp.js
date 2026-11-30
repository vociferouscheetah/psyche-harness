/**
 * sgrClamp.js — THE PALETTE CLAMP, PART TWO.
 *
 * `xtermTheme.ts` remaps the 16 ANSI slots onto the theme's text ladder. That
 * only holds for 16-colour output: `claude` emits 24-bit truecolor (e.g.
 * 38;2;215;119;87, its orange), which xterm renders literally, straight past
 * the theme table. No env lever downgrades it on Windows: FORCE_COLOR and TERM
 * are ignored by the platform sniff, and NO_COLOR flattens the emphasis channel
 * with everything else.
 *
 * So the stream is downconverted HERE, before xterm ever parses it: every
 * extended-colour SGR — truecolor (38;2;r;g;b / 48;2;…) and indexed
 * (38;5;n / 48;5;n) — is rewritten to the nearest of the 16 basic slots, and
 * the theme table maps those onto the ladder. The conversion is chalk's own
 * (ansi-styles' rgbToAnsi256 / ansi256ToAnsi, reproduced verbatim), so the
 * result is the stream a 16-colour claude would emit: orange lands on the red
 * slot, the greys land on white/dim, structure is preserved.
 *
 * Chunk boundaries are real: ConPTY splits output arbitrarily, so a sequence
 * can arrive as "\x1b[38;2;2" + "15;119;87m". A trailing partial CSI is held
 * back (bounded) and completed by the next chunk. Everything that is not an
 * SGR colour sequence — OSC titles, cursor moves, resets, bold — passes
 * through untouched.
 *
 * ponytail: colon-form SGR (38:2::r:g:b) and underline colour (58;…) pass
 * through unclamped — claude emits neither; add the forms if a future tenant
 * does.
 */

/** rgb → xterm-256 index. ansi-styles' `rgbToAnsi256`, verbatim. */
function rgbToAnsi256(red, green, blue) {
  if (red === green && green === blue) {
    if (red < 8) return 16;
    if (red > 248) return 231;
    return Math.round(((red - 8) / 247) * 24) + 232;
  }
  return (
    16 +
    36 * Math.round((red / 255) * 5) +
    6 * Math.round((green / 255) * 5) +
    Math.round((blue / 255) * 5)
  );
}

/** xterm-256 index → basic ANSI code (30-37 / 90-97). ansi-styles' `ansi256ToAnsi`. */
function ansi256ToAnsi(code) {
  if (code < 8) return 30 + code;
  if (code < 16) return 90 + (code - 8);

  let red;
  let green;
  let blue;
  if (code >= 232) {
    red = ((code - 232) * 10 + 8) / 255;
    green = red;
    blue = red;
  } else {
    code -= 16;
    const remainder = code % 36;
    red = Math.floor(code / 36) / 5;
    green = Math.floor(remainder / 6) / 5;
    blue = (remainder % 6) / 5;
  }

  const value = Math.max(red, green, blue) * 2;
  if (value === 0) return 30;

  let result = 30 + ((Math.round(blue) << 2) | (Math.round(green) << 1) | Math.round(red));
  if (value === 2) result += 60;
  return result;
}

const SGR = /\x1b\[([0-9;]*)m/g;

/** A trailing ESC, or an unterminated CSI prefix, that the next chunk completes. */
const PARTIAL_TAIL = /\x1b\[?[0-9;:]*$/;

/** Longer than any sane SGR — a run past this is garbage, flushed as-is. */
const CARRY_MAX = 64;

/**
 * THE BLACK CRUSH. chalk's formula rounds every dark colour — the grey a
 * selected row is highlighted with, the dimmest tier of secondary text, a
 * status block's fill — down to ANSI 30/40, which on pure-black glass is
 * INVISIBLE: a claude resume list's selection bar becomes black-on-black.
 * So only TRUE black stays black: anything else that lands on the black slot
 * is lifted one rung to brightBlack, the ladder's dimmest readable rung.
 */
function unclampBlack(base, nearBlack) {
  return base === 30 && !nearBlack ? 90 : base;
}

/** xterm-256 index → rgb, for classifying an indexed background. */
function ansi256ToRgb(code) {
  if (code >= 232) {
    const v = (code - 232) * 10 + 8;
    return [v, v, v];
  }
  code -= 16;
  const step = [0, 95, 135, 175, 215, 255];
  return [step[Math.floor(code / 36)], step[Math.floor((code % 36) / 6)], step[code % 6]];
}

/**
 * THE DIFF WASHES. Claude paints added/removed lines as DARK green/red
 * background fills. Dark colours crush to the black slot, and the lift above
 * would then paint additions and removals the same bar. So a dark red- or
 * green-dominant BACKGROUND keeps its meaning instead: it is routed to a
 * reserved 256-colour index — 22 for additions, 52 for removals — which
 * `xtermTheme.ts` themes as two dark washes. Background only: text never
 * picks up these hues, so every glyph stays on the ladder.
 */
function washFor(r, g, b) {
  const m = Math.max(r, g, b);
  if (m === 0 || m >= 140) return 0;
  if (g > r * 1.3 && g >= b * 1.3) return 22; // addition
  if (r > g * 1.3 && r >= b * 1.3) return 52; // removal
  return 0;
}

/**
 * Rewrite one SGR sequence: extended colour params → basic-16. `state` is the
 * owning pane's parser state — `state.banded` survives across sequences and
 * chunks, because the band's background and the black text on it arrive in
 * separate SGRs.
 */
function rewrite(seq, raw, state) {
  // Every SGR walks — the state machine (band, black foreground, reverse)
  // has to see fg/bg/reset tokens even in sequences with no extended colour.
  const p = (raw || '0').split(';');
  const out = [];
  let changed = false;
  for (let i = 0; i < p.length; i++) {
    const t = p[i];
    const isColour = t === '38' || t === '48';
    const toBg = t === '48' ? 10 : 0;
    /* THE BACKGROUND LAW: the glass carries no bands. An extended-colour
       background may only ever be true black, the brightBlack ground (dark
       neutrals — a claude list's selected row), or one of the two diff
       washes. Any brighter band — claude's sent-prompt band is
       48;2;106;155;204 — is SQUELCHED to bare black, and because claude
       paints BLACK text on that band, the squelch arms `banded`: while it
       holds, near-black foregrounds are rescued to the default foreground so
       the prompt reads as plain body text. `banded` clears on any bg change,
       bg reset (49) or full reset (0). Basic-16 backgrounds (SGR
       40-47/100-107, 48;5;0-15) pass through as themed slots: a 16-colour
       tool is already inside the theme table. */
    if (t === '0' || t === '49') {
      state.banded = false;
      if (t === '0') state.blackFg = false;
      out.push(t);
      continue;
    }
    /* REVERSE VIDEO IS NEUTRALIZED. Claude styles a QUEUED prompt — one sent
       while it works — with SGR 7, painting the glyphs in background-black
       on a bar. A sent prompt is BODY TEXT, no treatment at all. Claude's
       menus do not rely on reverse (selection there is colour + pointer), so
       7 and 27 both flatten to bare glass and default ink.
       ponytail: vim/less in a SHELL pane lose their reverse-video statusline
       and visual selection to this; if that ever bites, clamp per pane kind. */
    if (t === '7' || t === '27') {
      out.push('49', '39');
      state.blackFg = false;
      changed = true;
      continue;
    }
    /* DIM NEVER REACHES THE GLASS. xterm renders SGR 2 by HALVING THE INK'S
       ALPHA — while any glow under it stays at full strength, so a whole dim
       line (claude dims every queued/echoed prompt) reads as a glowing smear
       with faint text inside. Dim is a dimmer rung, not thinner ink: the
       token becomes the faint rung as solid colour. A following explicit fg
       (claude's dim-grey combos) simply overrides it. */
    if (t === '2') {
      out.push('90');
      state.blackFg = false;
      changed = true;
      continue;
    }
    if (isColour && p[i + 1] === '2' && i + 4 < p.length) {
      const r = +p[i + 2] || 0;
      const g = +p[i + 3] || 0;
      const b = +p[i + 4] || 0;
      if (toBg) {
        const wash = washFor(r, g, b);
        state.banded = false;
        if (wash) out.push('48', '5', String(wash));
        else if (r + g + b <= 30) out.push('40');
        else if (Math.max(r, g, b) < 140) out.push('100');
        else {
          out.push('40');
          state.banded = true;
          /* Claude sometimes sets the black text BEFORE painting the band it
             sits on (probed: /help emits fg 0;0;0, then the band). The black
             fg was emitted a sequence ago; rescue it now, before any glyph
             is drawn on the squelched ground. */
          if (state.blackFg) {
            out.push('39');
            state.blackFg = false;
          }
        }
      } else if (state.banded && r + g + b <= 90) {
        out.push('39');
        state.blackFg = false;
      } else {
        const base = unclampBlack(ansi256ToAnsi(rgbToAnsi256(r, g, b)), r + g + b <= 30);
        state.blackFg = base === 30;
        out.push(String(base));
      }
      i += 4;
      changed = true;
      continue;
    }
    if (isColour && p[i + 1] === '5' && i + 2 < p.length) {
      const code = Math.max(0, Math.min(255, +p[i + 2] || 0));
      if (toBg && code >= 16) {
        const [r, g, b] = ansi256ToRgb(code);
        const wash = washFor(r, g, b);
        state.banded = false;
        if (wash) out.push('48', '5', String(wash));
        else if (code === 16 || code === 232) out.push('40');
        else if (Math.max(r, g, b) < 140) out.push('100');
        else {
          out.push('40');
          state.banded = true;
          if (state.blackFg) {
            out.push('39');
            state.blackFg = false;
          }
        }
      } else if (toBg) {
        out.push(String(ansi256ToAnsi(code) + 10));
      } else if (state.banded && (code === 0 || code === 16)) {
        out.push('39');
        state.blackFg = false;
      } else {
        const base = unclampBlack(ansi256ToAnsi(code), code === 0 || code === 16 || code === 232);
        state.blackFg = base === 30;
        out.push(String(base));
      }
      i += 2;
      changed = true;
      continue;
    }
    if (t === '30') {
      if (state.banded) {
        out.push('39');
        changed = true;
      } else {
        state.blackFg = true;
        out.push(t);
      }
      continue;
    }
    // Any other explicit foreground clears the remembered black.
    if (/^(3[1-9]|9[0-7])$/.test(t)) state.blackFg = false;
    out.push(t);
  }
  return changed ? `\x1b[${out.join(';')}m` : seq;
}

/**
 * A stateful per-pane transformer: feed it every chunk on its way to
 * `term.write`. `reset()` drops a held partial — call it when a new attach
 * starts a fresh stream, so a dead stream's tail can never prefix a replay.
 */
export function makeSgrClamp() {
  let carry = '';
  const state = { banded: false, blackFg: false };
  const clamp = (chunk) => {
    let text = carry + chunk;
    carry = '';
    const tail = PARTIAL_TAIL.exec(text);
    if (tail && tail[0].length > 0 && tail[0].length <= CARRY_MAX) {
      carry = tail[0];
      text = text.slice(0, text.length - carry.length);
    }
    return text.replace(SGR, (seq, raw) => rewrite(seq, raw, state));
  };
  clamp.reset = () => {
    carry = '';
    state.banded = false;
    state.blackFg = false;
  };
  return clamp;
}
