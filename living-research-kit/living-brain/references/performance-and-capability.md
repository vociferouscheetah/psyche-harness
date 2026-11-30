# Performance, verification, and the capability layer

---

## PART 1 — Performance

### 1 · The two traps, with numbers

#### Trap 1 · Blurred shadows on anything that repaints

A `text-shadow` or `filter: drop-shadow()` expands the paint invalidation of
everything it touches by its blur radius, and re-rasterises whenever the content
changes. **This is raster work, off the main thread**, so a profiler showing only
main-thread time reports nothing wrong.

Traced on a 152×34 grid at 2.25 device pixel ratio, 120 full repaints:

| shadow stack | ms / repaint | vs none |
|---|---|---|
| 5 layers, out to 96px blur | **52.4** — 19 fps | 6.2× |
| 4 layers, out to 36px | 16.3 | 1.8× |
| 3 layers, out to 20px | 12.3 | 1.4× |
| **2 layers, out to 12px** | **9.5** | **1.05×** |
| none | 9.0 | 1× |

Two layers at ≤12px costs 5% more than *no glow at all*. The wide skirt was
carrying atmosphere, not legibility.

At a 2.25× device pixel ratio a 96px blur rasterises over a 216-device-pixel
radius, and it expands the damage rect of every row it touches by that much — so
one changed line repaints a band five lines tall, five blurred copies deep.

**Rule: no shadow with a radius over ~12px on anything that redraws.** Headings
and hero marks are fine — they paint once.

**To measure it** (`Performance.getMetrics` will not see it):

```js
await cdp.send('Tracing.start', {
  transferMode: 'ReportEvents',
  traceConfig: { includedCategories: ['disabled-by-default-devtools.timeline'] }
});
// …exercise…
await cdp.send('Tracing.end');
// sum `dur` over events named RasterTask / Paint / GPUTask
```

#### Trap 2 · Writing to the DOM when nothing moved

Rebuilding `d` on ~200 paths and `transform` on ~44 groups every frame is ~250
attribute writes per frame, each invalidating style and layout, to produce a
picture identical to the last one.

**Keep a motion budget:**

```js
let motion = 1;

function relax(dt) {
  if (!dragging && motion < 0.05) { motion = 0; return; }   // settled
  …
  let m = 0;
  for (const id in off) {
    const bx = off[id][0], by = off[id][1];
    off[id][0] *= 0.992; off[id][1] *= 0.992;
    m += Math.abs(off[id][0]-bx) + Math.abs(off[id][1]-by);
  }
  motion = dragging ? 1 : m;
}

// in the frame loop
relax(dt);
if (motion > 0.02 || dragging || focusMoving) stepLayout();
```

Measured: continuous layout → **0 layouts in 4 seconds** at rest.

### 2 · Do not animate hundreds of SVG elements

Giving each of 334 growth stubs its own CSS opacity keyframe is a repaint storm.
SVG geometry does not get its own compositor layer, so each element dirties the
tree on its own schedule.

**Options, best first:**

1. **Delete the animation.** If something else already provides motion — impulses
   travelling the sprouts — the ambient pulse is redundant *and* less meaningful.
2. **Bucket it.** Wrap elements into 3–6 phase groups and animate the groups.
   Six animated elements instead of 334.
3. **Move it to canvas.** One loop, no DOM.

### 3 · Index, do not scan

```js
// built once
const BY_NODE = {};
for (const q of strands) {
  (BY_NODE[q.dataset.a] ||= []).push(q);
  (BY_NODE[q.dataset.b] ||= []).push(q);
}

// per frame — a dozen strands, not two hundred
for (const q of BY_NODE[heldId] || []) …
```

### 4 · Composite the static overlays

Vignettes, scanlines and grain sit *on top* of a surface that repaints. Without a
layer of their own they are re-rasterised inside every damage rect the map
produces.

```css
.overlay::before, .overlay::after { will-change: transform }
```

Two extra layers per pane. Cheap, and it takes them out of the map's repaint
path entirely.

### 5 · The wiring goes on the GPU from the start

This used to be filed as a scaling escape hatch for past 300 nodes. It is not —
it is the starting position, and retrofitting it means writing the layer twice.

Wires and dendrites are the bulk of the geometry, and Canvas2D has to rebuild all
of it every frame because a `Path2D` cannot hold geometry between frames. That is
**18.6ms of JavaScript per frame while dragging a body**, a hard 54fps ceiling on
any hardware. The same layer on the GPU costs **0.03ms**, because the geometry is
uploaded once and the vertex shader moves it. Architecture, shaders and pitfalls
are in `webgl-weft.md`.

What still helps on the Canvas2D layers:

- **Cull off-screen work.** Read the view rect from the canvas transform and skip
  anything outside it plus a pad. The cheapest large win there is.
- **Cap soft effects in device pixels,** not world units — a 34-unit halo becomes
  46× the pixels at 3.4× zoom on a 2× display.
- **Build at the origin and `translate()`.** Position-independent paths and
  gradients cache per radius instead of per node.
- **Throttle the signal count, never the signal alpha.** Fading them draws the
  same pixels for the same cost.

### 6 · The budget

**A reference point, not a gate.** Measured on one fast desktop at 120Hz with 59
bodies. The frame budget is one frame at whatever the display runs at — 16.7ms at
60Hz is the ordinary case and there is plenty of room in it. Only the JS figure
is portable across machines; frame rate is a property of the hardware, and a
build showing 0.4ms of JS at 30fps under a software rasteriser is working
correctly. If a machine cannot hold the frame, drop a quality tier (SKILL.md
§11.3) rather than treating the numbers below as a target to hit.

| section | at rest | dragging |
|---|---|---|
| bodies (Canvas2D) | 0.54ms | 0.54ms |
| traffic (Canvas2D) | 0.36ms | 0.36ms |
| physics | 0.14ms | 0.31ms |
| wires + dendrites (WebGL) | 0.03ms | 0.03ms |
| **total JS** | **1.57ms** | **2.53ms** |

| item | target |
|---|---|
| main thread, at rest | **< 2ms** |
| main thread, dragging | **< 3ms** |
| layouts, idle | **0** |
| DOM attribute writes, idle | **0** |
| SVG elements with their own animation | **0** |
| concurrent impulses | ≤ 16 |
| concurrent sparks | ≤ 14 |
| shadow layers on repainting content | ≤ 2, radius ≤ 12px |
| soft effects capped in device pixels | all of them |

---

## PART 2 — Verification

### 7 · Drive the real device

```js
// WRONG — bypasses hit-testing, pointer capture, and event retargeting,
// which is exactly the machinery that breaks.
el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

// RIGHT
const M = (type, cc) => cdp.send('Input.dispatchMouseEvent',
  { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: cc });
await M('mousePressed', 1); await M('mouseReleased', 1);
await M('mousePressed', 2); await M('mouseReleased', 2);
```

A synthetic dispatch delivers straight to the element. It will pass against a
feature that cannot work with a mouse. This happened twice in the reference
build.

### 8 · Assert geometry, not classes

"A class was applied" passes on a feature that renders nothing.

```js
checks.push(['opened body sits at the centre',
  Math.hypot(focus[0]-W/2, focus[1]-H/2) < 70]);
checks.push(['links form a ring',
  radii.length > 5 && mean > 150]);
checks.push(['the ring is even, not a smear',
  (Math.max(...radii) - Math.min(...radii)) < mean * 0.85]);
checks.push(['the ring is on screen',
  onScreen >= radii.length - 1]);
```

### 9 · Sample the canvas to prove motion

```js
const ink = () => {
  const c = document.querySelectorAll('canvas')[1];
  const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
  let lit = 0, sig = 0;
  for (let y = 0; y < c.height; y += 4)
    for (let x = 0; x < c.width; x += 4) {
      if (d[(y*c.width+x)*4+3] > 12) { lit++; sig += x*7919 + y*104729; }
    }
  return { lit, sig };
};
// two samples ~1.4s apart: `lit` proves it draws, `sig` proves it moves
```

`lit` is also how you compare light budgets between designs. In one measurement
the wavefront version put 14,018 lit samples on screen against the travelling
version's 1,007 for the same map — a fourteenfold difference that was obvious in
the number long before it was obvious to the eye.

### 10 · When a test fails, suspect the test's own timing

A double-click verification failed for two rounds because each CDP input is a
separate websocket round-trip — the two presses were **618ms** apart, outside a
400ms detection window. The feature had been correct the whole time.

Log the interval the code actually observes before changing the code.

### 11 · Never drop a check when you rewrite the harness

A harness testing four features and silently missing the fifth will go green on a
feature that no longer exists. In the reference build, replacing a region of the
source by index boundaries deleted the click and Escape handlers outright — and
the harness that would have caught it had been rewritten without that check.

---

## PART 3 — The capability layer (skills on/off)

*Design for planned functionality.*

### 12 · Placement is derived, not declared

Run **the capability's own description** through the same index the topics use.
It lands where the library says it belongs.

```python
for cap in capabilities:
    h = hits(db, cap["description"], n=20)
    cap["to"] = [t for t in topics if len(set(h) & set(hitmap[t])) >= 2][:3]
    cap["unanchored"] = not cap["to"]
```

Two readings fall out for free:

- **Mass with no capability** — research you cannot act on.
- **Capability with no mass** — loaded every session, paid for every session,
  backed by nothing. Draw these in an *unanchored* gutter at the edge, with no
  wire, because there is no honest wire to draw.

### 13 · The toggle

Most agent runtimes have no per-skill switch. The honest mechanism is renaming
the entry file aside:

```
<skills-root>/<name>/SKILL.md  →  <skills-root>/<name>/SKILL.md.off
```

Reversible, lossless, and the runtime simply stops seeing it.

**This writes into user configuration. Five rules:**

1. **Explicit root allowlist.** The toggler may touch nothing outside declared
   skill directories. Resolve to an absolute path and verify containment *after*
   resolution, not before.
2. **Append-only receipt log** — `{when, skill, from, to, actor}`.
3. **Restore-all driven by the log**, not by guessing at filenames.
4. **Rename only. Never delete, never edit contents.**
5. **Refuse on ambiguity.** If the path does not match the expected shape
   exactly, do nothing and say why.

```js
const ROOTS = [resolve(CONFIG_HOME, 'skills')];
function assertInsideAllowlist(p) {
  const full = resolve(p);
  if (!ROOTS.some(r => full.startsWith(r + sep)))
    throw new Error('refusing: ' + full + ' is outside the skill roots');
}
```

### 14 · Visual state

| state | body | wire |
|---|---|---|
| on | filled `--accent`, glowing | carries current |
| off | hollow ring, `--accent-dim` | present, dark, dashed |

Keeping the dark wire matters: you can see the *shape* of what you switched off,
which makes it an experiment rather than a deletion.

### 15 · Measuring the effect — be honest

Toggling is easy. Proving it helped is not.

**Measurable automatically:** tokens per session, tool calls per task, time to
first edit, context bytes at startup, number of skills loaded.

**Not measurable automatically:** whether the output was better.

Build a **lab notebook**, not a benchmark:

```jsonc
{
  "config": "cpp-testing:off, resolve-*:off",
  "from": "2026-08-08T10:00Z",
  "sessions": 14,
  "metrics": { "medianTokens": 41200, "medianToolCalls": 23, "startupBytes": 88_000 },
  "note": "…the human's own judgement, typed by the human…"
}
```

Anything claiming to score quality automatically is lying. The metrics tell you
what it *cost*; only the person can tell you what it was *worth*.
