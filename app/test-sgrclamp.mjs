/**
 * test-sgrclamp.mjs — the runnable check for the palette clamp's part two.
 * Run: node app/test-sgrclamp.mjs
 *
 * The expectations are chalk's own downconversion, hand-verified:
 * rgb(215,119,87) → 256-index 174 → ANSI 31 (the red slot in xtermTheme.ts).
 */
import assert from 'node:assert/strict';
import { makeSgrClamp } from './src/lib/sgrClamp.js';

const ESC = '\x1b';
const c = makeSgrClamp();

// Claude's orange, exactly as captured from a live pane.
assert.equal(c(`${ESC}[38;2;215;119;87mX`), `${ESC}[31mX`, 'orange → red slot');

// The banner greys and its black background.
assert.equal(c(`${ESC}[38;2;153;153;153mY`), `${ESC}[37mY`, 'grey → white slot');
assert.equal(c(`${ESC}[48;2;0;0;0mZ`), `${ESC}[40mZ`, 'black bg → basic black bg');

// Indexed 256-colour. Text keeps its slot; a bright bg obeys the background
// law and is squelched to bare black.
assert.equal(c(`${ESC}[38;5;208mA`), `${ESC}[91mA`, '256 fg → bright red slot');
assert.equal(c(`${ESC}[48;5;208mB${ESC}[49m`), `${ESC}[40mB${ESC}[49m`, 'bright 256 bg → squelched band');

// The black crush: dark-but-not-black lifts to brightBlack, the dimmest
// readable rung, instead of vanishing into the ground. A claude resume list
// highlights its selected row with exactly this kind of dark-grey bar.
assert.equal(c(`${ESC}[48;2;40;40;40mS`), `${ESC}[100mS`, 'dark-grey bg → ghost bg, not black');
assert.equal(c(`${ESC}[38;2;60;60;60mD`), `${ESC}[90mD`, 'dim grey fg → ghost, not invisible');
assert.equal(c(`${ESC}[48;5;236mI`), `${ESC}[100mI`, 'indexed dark bg → ghost bg');
assert.equal(c(`${ESC}[38;5;16mT`), `${ESC}[30mT`, 'indexed true black stays black');
assert.equal(c(`${ESC}[38;2;5;5;5mN`), `${ESC}[30mN`, 'near-black (sum<=30) stays black');

// The background law: claude's sent-prompt band (mid-blue, black text on it)
// is squelched to bare glass, and the black text riding it is rescued to the
// default foreground. The rescue ends with the band. (Reset first:
// the near-black case above legitimately armed the black-fg memory.)
c(`${ESC}[0m`);
assert.equal(
  c(`${ESC}[48;2;106;155;204m${ESC}[38;2;0;0;0mhi${ESC}[49m${ESC}[38;2;0;0;0mx`),
  `${ESC}[40m${ESC}[39mhi${ESC}[49m${ESC}[30mx`,
  'band squelched, its black text rescued, rescue ends at bg reset',
);
assert.equal(c(`${ESC}[0m`), `${ESC}[0m`, 'reset passes through');

// The ordering hole: claude sets black text BEFORE painting its band. The
// remembered black fg is rescued in the same breath the band is squelched.
assert.equal(c(`${ESC}[38;2;0;0;0m`), `${ESC}[30m`, 'black fg emitted (and remembered)');
assert.equal(
  c(`${ESC}[48;2;106;155;204mT`),
  `${ESC}[40;39mT`,
  'band squelch rescues the earlier black fg',
);
c(`${ESC}[0m`);

// Dim becomes the faint rung as SOLID ink — half-alpha glyphs under a
// full-strength glow read as a "highlighted" line.
assert.equal(c(`${ESC}[2mD`), `${ESC}[90mD`, 'dim → faint rung, full alpha');
assert.equal(c(`${ESC}[1;2mE`), `${ESC}[1;90mE`, 'bold survives beside translated dim');
assert.equal(c(`${ESC}[38;2;2;2;2mF`), `${ESC}[30mF`, 'a literal 2 inside a colour triple is untouched');

// Reverse video is neutralized: a queued prompt is body text, no treatment.
assert.equal(c(`${ESC}[7mQ`), `${ESC}[49;39mQ`, 'reverse → bare glass, default ink');
assert.equal(c(`${ESC}[27mR`), `${ESC}[49;39mR`, 'reverse-off → the same bare glass');

// Diff washes: dark green/red BACKGROUNDS keep their meaning as reserved
// indices (themed as two dark washes) instead of crushing into the same bar.
assert.equal(c(`${ESC}[48;2;35;66;41mA`), `${ESC}[48;5;22mA`, 'dark green bg → addition wash');
assert.equal(c(`${ESC}[48;2;80;40;40mR`), `${ESC}[48;5;52mR`, 'dark red bg → removal wash');
assert.equal(c(`${ESC}[48;5;22mK`), `${ESC}[48;5;22mK`, 'wash index is stable');
assert.equal(c(`${ESC}[38;2;0;80;0mF`), `${ESC}[90mF`, 'dark green FG lifts to ghost — washes are bg-only');

// Compound params survive around the rewrite.
assert.equal(
  c(`${ESC}[1;38;2;215;119;87;4mC`),
  `${ESC}[1;31;4mC`,
  'bold + colour + underline keeps its neighbours',
);

// Non-colour sequences and plain text pass through byte-for-byte.
const plain = `${ESC}[0m${ESC}[1mbold${ESC}[m v1.8; done ${ESC}]0;title\x07`;
assert.equal(c(plain), plain, 'resets, bold, OSC, and literal "8;" untouched');

// A sequence split across chunks: held, then completed.
assert.equal(c(`${ESC}[38;2;2`), '', 'partial tail is held back');
assert.equal(c(`15;119;87mD`), `${ESC}[31mD`, 'completed across the boundary');

// reset() drops a held tail so a new stream starts clean.
assert.equal(c(`${ESC}[38;2;9`), '', 'tail held');
c.reset();
assert.equal(c('fresh'), 'fresh', 'reset cleared the tail');

// A garbage run longer than any sane SGR is flushed, not held forever.
const garbage = `${ESC}[${'9;'.repeat(64)}`;
assert.equal(c(garbage), garbage, 'oversized partial flushes as-is');
c.reset();

console.log('sgrClamp: all checks pass');
