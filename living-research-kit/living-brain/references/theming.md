# Theming

The whole map draws from fourteen tokens. Swap the values, keep the names.

---

## 1 · The contract

```css
:root {
  /* ground */
  --ground:        #000000;   /* the canvas */

  /* bodies */
  --body-core-hi:  #eaf3ff;   /* core of the largest bodies */
  --body-core-mid: #cfe0ff;   /* core of mid bodies */
  --body-core-lo:  #9fc0ff;   /* core of small bodies */
  --body-glow:     #2f6bff;   /* radial bloom — the base hue */

  /* wiring */
  --wire:          #2f6bff;   /* primary strand */
  --wire-dim:      #2450c2;   /* second/third strand, arbor, unformed growth */

  /* life */
  --signal:        #7fa4ff;   /* impulse trail */
  --signal-hot:    #9fc0ff;   /* impulse head, and the wash under it */
  --spark:         #d6e8ff;   /* discharge arcs — near-white in every theme */

  /* capability */
  --accent:        #e8b84b;   /* a different FAMILY, not a lighter shade */
  --accent-dim:    #6b5a2e;   /* switched off */

  /* type */
  --text:          #9fc0ff;
  --text-sub:      #3d4f8f;
}
```

### Two populations, two colours

**The map holds two kinds of thing, and the palette is how a reader tells them
apart at a glance — before reading a single label.**

| | primary hue | secondary hue |
|---|---|---|
| what it means | the **library**: markdown notes, folders, files, projects — things you *wrote* | **capability**: skills, tools, saved memory — things that *act on* what you wrote |
| tokens | `--body-core-*`, `--body-glow`, `--wire`, `--wire-dim`, `--signal`, `--text` | `--accent`, `--accent-dim` |
| where it shows | body fill and bloom, strands, impulses, labels | body fill and bloom, its wires, its dendrites, its rare sparks |
| roughly how much | ~90% of everything drawn | ~10%, and *much* less than that in motion |

The split has to hold in **all four** places or it stops reading. A gold body on
blue wires with blue dendrites is a blue map with gold dots in it. Colour the
node, the wires leaving it, the unformed growth around it, and any impulse
travelling on it — then the two populations are legible even in a thumbnail.

Concretely, on the running example's map: *Fermentation* and *Marathon Training*
are primary-hue bodies; a `recipe-scaler` skill sitting between *Fermentation*
and *Bread* is a secondary-hue body, on secondary-hue wires, with secondary-hue
dendrites — and it sparks about a twentieth as often as the subjects around it.

**Reference the class, never the colour, in code.** Write `n.kind === 'skill'`
and look the hue up; never `if (colour === gold)`. Themes swap the values, and a
map that branches on the value breaks the moment someone picks the light theme.

### Three rules that hold in every palette

**1 · The accent is a different family, not a different shade.**
If capabilities are a lighter version of the wire hue, they read as "more
important wires". They must read as a *different kind of thing*. Blue tissue →
gold capability. Amber tissue → cyan capability. Teal tissue → magenta.

**1b · The secondary population must be RARE in motion.**
This is the rule that is easiest to miss and does the most damage. Capability is
roughly a third of the bodies in the reference build, so if ambient activity is
distributed evenly, a third of every spark is gold — and gold stops meaning
"a different kind of thing" and starts meaning "the map's second favourite
colour". Hold the secondary hue to **about one animation in twenty**. It reads as
punctuation. See neurons-and-interaction.md §3 for the pool that enforces it.

A useful check: pause on a random frame. If you can count more than one or two
secondary-hue moving elements, it is too much.

**2 · The signal is made of the base hue, not white.**
White reads as a spark sitting on a wire. The base family reads as the map's own
substance moving through itself. Reserve near-white for `--spark`, where a hard
discharge is correct.

### Derived values, not new tokens

```
strand opacity    s1 .26   s2 .17   s3 .11
arbor opacity     .085
unformed growth   .16 static     (never animate these — performance.md)
gap ring          --accent at .6, dasharray 3 5
core radius       r * 0.17 + 2.5
bloom radius      r * 1.85
```

**These alphas are not portable across hues, and the failure is silent.** They
were calibrated against the reference `--wire-dim` of `#2450c2`, a bright blue.
§0 invites the owner to choose their own hue; a teal `--wire-dim` sits near
`#0b6f66`, and `.16` of that on a dark ground is effectively black. On one build
the entire arbor was invisible on every body under r≈35, and the documented
remedy — soften the bloom gradient — was treating the wrong cause.

Derive the alpha from the colour's actual contrast against the ground rather
than hard-coding it. `references/palette.js` does this (`alphaFor`) and warns
when a chosen hue has pushed it a long way from the reference value.

---

## 2 · Complete palettes

### Cobalt — the reference
Cool blue tissue, warm gold capability, true black. Reads as a scientific
instrument.

```css
--ground:#000000;  --body-glow:#2f6bff;  --wire:#2f6bff;  --wire-dim:#2450c2;
--body-core-hi:#eaf3ff; --body-core-mid:#cfe0ff; --body-core-lo:#9fc0ff;
--signal:#7fa4ff; --signal-hot:#9fc0ff; --spark:#d6e8ff;
--accent:#e8b84b; --accent-dim:#6b5a2e;
--text:#9fc0ff;   --text-sub:#3d4f8f;
```

### Amber CRT
A phosphor terminal. Single-hue discipline, capability in cyan so it cannot be
mistaken for hot amber.

```css
--ground:#08060a;  --body-glow:#ff9d2f;  --wire:#ff9d2f;  --wire-dim:#a35c10;
--body-core-hi:#fff4e0; --body-core-mid:#ffd9a0; --body-core-lo:#ffb45e;
--signal:#ffc46b; --signal-hot:#ffe3b0; --spark:#fff0d8;
--accent:#4fd6d0; --accent-dim:#1f5a58;
--text:#ffc46b;   --text-sub:#7a4d18;
```

### Bioluminescent
Deep sea. Teal tissue, magenta capability. The most organic of the five.

```css
--ground:#01080c;  --body-glow:#17c8b4;  --wire:#17c8b4;  --wire-dim:#0b6f66;
--body-core-hi:#e6fffb; --body-core-mid:#9df3e6; --body-core-lo:#4fdcc7;
--signal:#63e6d4; --signal-hot:#b6fff4; --spark:#ddfffa;
--accent:#ff5fa2; --accent-dim:#6d2647;
--text:#7fe8da;   --text-sub:#1f5f58;
```

### Ink — light theme
Paper ground, graphite tissue, vermilion capability. **Requires compositing
changes** — see §3.

```css
--ground:#f7f5f0;  --body-glow:#4a5b7a;  --wire:#4a5b7a;  --wire-dim:#9aa6bb;
--body-core-hi:#16202f; --body-core-mid:#33415c; --body-core-lo:#5b6c8a;
--signal:#2f4266; --signal-hot:#16202f; --spark:#16202f;
--accent:#c94f2c; --accent-dim:#e2b8ab;
--text:#26314a;   --text-sub:#8b95a8;
```

### Solar
Warm parchment on dark, violet capability. Good for archives and libraries.

```css
--ground:#0d0a06;  --body-glow:#e0a33c;  --wire:#e0a33c;  --wire-dim:#8a6220;
--body-core-hi:#fff6e4; --body-core-mid:#ffdfa8; --body-core-lo:#f0bd63;
--signal:#f0c477; --signal-hot:#fff0cf; --spark:#fff8ea;
--accent:#9b7bff; --accent-dim:#3d3268;
--text:#f0c477;   --text-sub:#6b5426;
```

---

## 3 · Light themes need different compositing

Every dark palette draws with additive blending so overlapping light sums:

```js
ctx.globalCompositeOperation = 'lighter';
```

**On a light ground this is wrong** — additive blending on white produces white,
and the map disappears. For Ink:

```js
ctx.globalCompositeOperation = 'source-over';
```

and scale the alphas down (roughly ×0.6), because dark ink on paper reaches full
contrast far sooner than light on black. The radial bloom also needs inverting:
a *darkening* radial rather than a brightening one.

Treat a light theme as a real port, not a token swap. It is the one palette that
touches drawing code.

---

## 4 · Deriving from an existing design system

If the map lives inside an application that already has tokens, **read them at
runtime** rather than hand-copying values. A hand-written copy is a second source
of truth and it will drift.

```js
const css = getComputedStyle(document.documentElement);
const tok = (name, fallback) => (css.getPropertyValue(name).trim() || fallback);

const THEME = {
  ground:  tok('--ground', '#000'),
  glow:    tok('--brand-fill', '#2f6bff'),
  signal:  tok('--brand-text', '#7fa4ff'),
  hot:     tok('--brand-bright', '#9fc0ff'),
  accent:  tok('--brand-accent', '#e8b84b'),
  text:    tok('--brand-text', '#9fc0ff'),
  textSub: tok('--brand-faint', '#3d4f8f'),
};
```

Canvas needs numeric components for `rgba()` interpolation, so parse once at
startup:

```js
const rgb = (hex) => {
  const h = hex.replace('#','');
  const v = h.length === 3 ? h.split('').map(c=>c+c).join('') : h;
  return [parseInt(v.slice(0,2),16), parseInt(v.slice(2,4),16), parseInt(v.slice(4,6),16)].join(',');
};
```

---

## 5 · Other customisation axes

Expose these as data attributes on the root so they can be toggled without a
rebuild.

### Motion

```css
:root[data-motion='calm']  { --signal-cap: 6;  --spark-cap: 4 }
:root[data-motion='still'] { --signal-cap: 0;  --spark-cap: 0 }
@media (prefers-reduced-motion: reduce) { /* still, automatically */ }
```

`still` must be the automatic behaviour under `prefers-reduced-motion`, and it
must actually stop the rAF loop rather than just hiding things.

### Density

Moves the tier-1 label threshold. `sparse` shows projects only; `dense` letters
everything that fits.

```js
const TIER1_MIN = { sparse: 20, normal: 7, dense: 3 }[density];
```

### Growth

```js
const GROWTH = { off: 0, subtle: 0.6, normal: 1, lush: 1.6 }[growth];
// multiplies sprout trunk length; `off` skips generation entirely
```

### Glow weight

The single most expensive visual property. Expose it, and state the cost:

```css
:root[data-glow='full']  { --shadow: 0 0 2px …, 0 0 12px …, 0 0 40px … }  /* ~5x cost */
:root[data-glow='lean']  { --shadow: 0 0 2px …, 0 0 12px … }              /* default */
:root[data-glow='none']  { --shadow: none }
```

### Palette

```js
document.documentElement.dataset.theme = 'bioluminescent';
```

with each palette as a `:root[data-theme='…']` block. Persist to
`localStorage`; read it before first paint to avoid a flash.

---

## 6 · Accessibility notes

- **Never encode meaning in hue alone.** The classes are also distinguished by
  size, core brightness, and — for a switched-off capability — a hollow ring
  instead of a filled body.
- **Label contrast.** `--text` on `--ground` should clear 4.5:1. The reference
  Cobalt palette is 7.1:1; Bioluminescent is 6.8:1; check any palette you invent.
- **Never place `--accent` text adjacent to `--wire` text at label size** if they
  are close in luminance. A warm accent against a cool base hue commonly measures
  around 2.4:1 against each other, so an accent like that belongs in *fills and
  marks*, appearing as text only where it is isolated.
- **Focus rings.** Every body has `tabindex="0"`; keyboard focus must show the
  same reveal as hover (`.tier2:focus text { opacity: 1 }`) and a visible outline.
- **The map needs a text alternative.** A collapsed list of topics with counts and
  their links, in the DOM, is enough — and doubles as a useful view in its own
  right.
