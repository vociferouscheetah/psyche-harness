# Layout and render

The force pass, the label placer, the geometry helpers. Constants are annotated
with *why* — copying them without understanding is how you get a tight ball in an
empty sky.

---

## 1 · The force pass

```js
const W = 1120, H = 860;

// Deterministic PRNG. Never Math.random() in layout — you want the same
// composition every reload, or you cannot tune anything.
let seed = 20260808;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const rr  = (a, b) => a + rnd() * (b - a);

// Repulsion mass: pow(r, 1.4), NOT r².
// With r², a large body shoves the whole graph away and ends up expelled to the
// rim of the space it created. 1.4 keeps big bodies influential without exile.
nodes.forEach(n => n.m = Math.pow(n.r, 1.4) * (n.class === 'topic' ? 3 : 1.7));

// Degree drives centring. A hub belongs in the middle because everything
// reaches it, not because it is heavy. THIS is the line that stops projects
// being flung outward.
const deg = {};
for (const [a, b] of E) { deg[a] = (deg[a]||0) + 1; deg[b] = (deg[b]||0) + 1; }

// Springs: heavier links sit closer and pull harder.
const springs = E.map(([a, b, w]) => [ix[a], ix[b],
  158 + 300 / (w + 1),        // rest length
  0.009 + w * 0.0014          // stiffness
]);

// Seed on a ring so the sim starts unfolded rather than exploding out of a point.
nodes.forEach((n, i) => {
  const a = (i / nodes.length) * 6.283 + rr(-0.2, 0.2);
  const rad = n.pole ? 0 : 170 + rr(-40, 110);
  n.x = W/2 + Math.cos(a) * rad;
  n.y = H/2 + Math.sin(a) * rad * 0.86;
  n.vx = n.vy = 0;
});

for (let it = 0; it < 1000; it++) {
  const cool = 1 - it / 1000;

  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      let dx = b.x - a.x, dy = b.y - a.y, d2 = dx*dx + dy*dy;
      if (d2 < 1) { dx = rr(-1,1); dy = rr(-1,1); d2 = 1; }
      const d = Math.sqrt(d2);
      let f = (a.m + b.m) * 5.4 / d2;
      // Shove when the GLOWS collide, not the cores. A body's ink is r*1.85,
      // so spacing on r alone lets the blooms sit inside one another and the
      // labels stack. 1.62 leaves them touching at the edge of the bloom.
      const gap = d - ((a.r + b.r) * 1.62 + 34);
      if (gap < 0) f += -gap * 0.6;
      const fx = dx/d*f, fy = dy/d*f;
      a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
    }
  }

  for (const [i, j, rest, k] of springs) {
    const a = nodes[i], b = nodes[j];
    const dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx,dy) || 1;
    const f = (d - rest) * k, fx = dx/d*f, fy = dy/d*f;
    a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
  }

  for (const n of nodes) {
    if (n.pole) {                       // pinned; its lobe follows on springs
      n.vx += (W * n.pole[0] - n.x) * 0.055;
      n.vy += (H * n.pole[1] - n.y) * 0.055;
    } else {
      const c = 0.0010 + (deg[n.id] || 0) * 0.00058;
      n.vx += (W/2 - n.x) * c;
      n.vy += (H/2 - n.y) * c * 1.28;   // harder vertically → round, not oval
    }
    // Soft disc wall. A force layout has no opinion about SHAPE; without this
    // it settles into whatever diagonal smear the edges imply.
    const ddx = n.x - W/2, ddy = (n.y - H/2) * (W/H), dd = Math.hypot(ddx,ddy) || 1;
    const R = W * 0.44;
    if (dd > R) { const p = (dd - R) * 0.055; n.vx -= ddx/dd*p; n.vy -= ddy/dd*p; }

    n.x += n.vx * 0.52 * cool;  n.y += n.vy * 0.52 * cool;
    n.vx *= 0.80;               n.vy *= 0.80;
  }
}
```

### Normalisation — extent is decided here, not by the sim

```js
let a=1e9, b=-1e9, c=1e9, d=-1e9;
for (const n of nodes) {
  a = Math.min(a, n.x - n.r); b = Math.max(b, n.x + n.r);
  c = Math.min(c, n.y - n.r); d = Math.max(d, n.y + n.r);
}
// Padding must clear the LABELS (~30px below a body), not just the radius.
const padX = 74, padY = 70;
const kx = (W - 2*padX) / (b - a), ky = (H - 2*padY) / (d - c);
const ox = (a + b) / 2, oy = (c + d) / 2;
for (const n of nodes) {
  n.x = W/2 + (n.x - ox) * kx;
  n.y = H/2 + (n.y - oy) * ky;
}
// Radii are NOT scaled. Spreading positions without growing discs is exactly
// what unstacks the labels.
```

### Contacts — resolve them positionally, after the forces

The repulsion term in §1 is a *soft* constraint competing with springs, centring
and a cooling schedule. It will usually keep bodies apart. It will not always,
and in the reference build four pairs of capability bodies finished the sim
overlapping by 1.3 to 4.2px — visible as one smudged disc instead of two.

The tempting fix is to raise the clearance until they separate. **Do not** — see
the next subsection. Instead, run a positional pass after the forces are done:

```js
// Forces decide the COMPOSITION. This only guarantees the invariant the forces
// could not quite reach. A body with clearance never moves, so the composition
// you tuned survives exactly.
for (let pass = 0; pass < 40; pass++) {
  let worst = 0;
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const need = a.r + b.r + 5;                 // 5px of daylight, always
      let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
      if (d >= need) continue;
      if (d < 0.01) { dx = rr(-1,1); dy = rr(-1,1); d = Math.hypot(dx,dy) || 1; }
      const push = (need - d) / 2, ux = dx/d, uy = dy/d;
      a.x -= ux*push; a.y -= uy*push;             // each gives half
      b.x += ux*push; b.y += uy*push;
      if (push > worst) worst = push;
    }
  if (worst < 0.05) break;                        // converged
}
```

Forty passes is a ceiling, not a cost — it converges in three or four on a real
graph and breaks out. Run it **before** normalisation, so the extent still
accounts for whatever it nudged.

### Clearance is a threshold, not a dial

The single most expensive thing to learn about this layout:

> Nudging the clearance constant from `(ra+rb)·1.05 + 10` to `(ra+rb)·1.22 + 14`
> — a change of a few pixels per pair — took the secondary population from
> *scattered through the web, 1.17× tighter than the primary* to *a distinct
> cluster in the middle, 1.52× tighter*.

Nothing is wrong with either number. The clearance term is **latent**: below a
certain value it almost never activates, and the bodies are positioned entirely
by their springs. Above it, it activates on many pairs at once, and the extra
energy lets the other weak terms — mutual attraction, centring — reorganise the
whole set into a different equilibrium basin.

Three consequences worth internalising:

1. **Change clearance in small steps and re-measure the composition every time.**
   Not just "do they overlap" — measure spread and distance-from-centre too.
2. **Never fix a local contact with a global constant.** That is what the
   positional pass above is for.
3. **Seed your PRNG** (§1) so a re-run is comparable. If the layout is random you
   cannot tell a parameter effect from noise, and you will chase both.

### Spacing and size conventions

The numbers the reference build settled on, and what each one is protecting.

| quantity | value | protects |
|---|---|---|
| topic radius | `7 + 1.05·n^0.75` | ratios stay legible; see SKILL.md §1.3 |
| project radius | `FLOOR + n^0.7`, FLOOR ≈ 34 | the smallest project still outranks a mid topic |
| repulsion mass | `pow(r, 1.4)` | big bodies influential, not exiled |
| centring weight | `0.0010 + degree·0.00058` | hubs centre because they are *reached*, not heavy |
| spring rest | `158 + 300/(w+1)` | heavy links sit closer |
| glow clearance | `(ra+rb)·1.62 + 34` | blooms touch, never interpenetrate |
| hard clearance | `ra + rb + 5` (positional pass) | discs never merge |
| normalisation pad | `padX 74`, `padY 70` | labels clear the frame, not just radii |
| label offset | ~30px below the body | measured into `padY`, or the bottom row clips |
| radii after normalisation | **not scaled** | spreading positions is what unstacks labels |

**Two populations, one web.** When the map carries a secondary class (§theming),
resist the urge to give it its own force regime. Measured over several attempts:

| secondary spread vs primary | reads as |
|---|---|
| ~1.0× | indistinguishable — the split is doing no work |
| **~1.15–1.3×** | **one web with a slight gather — what you want** |
| ≥1.5× | two separate populations; the map looks like two maps |

Same for distance from centre: a **30–50px** inward lean says "these sit among
the work they serve". Past ~90px they have withdrawn into a core of their own.

### Tuning table

| symptom | change |
|---|---|
| tight ball in empty sky | centring too strong — it is deciding size as well as shape. Lower it and let normalisation fill the frame. |
| big nodes on the rim | repulsion mass is `r²`. Use `pow(r,1.4)` and centre by degree. |
| diagonal smear | no disc wall. Add §1 step 5. |
| oval, not round | raise the vertical centring multiplier (1.28 → 1.4). |
| labels overlapping | raise the glow-gap multiplier (1.62 → 1.9), not the repulsion. |
| crowded overall | longer spring rest lengths *and* stronger repulsion together. Do not shrink nodes. |
| bottom row clipped | `padY` is accounting for radius but not for labels. |
| two discs merged into one smudge | positional contact pass missing — do NOT raise the clearance constant. |
| one clearance tweak reorganised everything | you crossed the latency threshold. Revert, step smaller, re-measure spread. |
| secondary class reads as a separate map | it is >1.5× tighter than the primary. Weaken its mutual attraction and any centroid anchor. |
| layout differs every reload | `Math.random()` somewhere in the sim. Seed it. |

---

### What the camera fits at startup

Normalisation gives you a known content box. **Fit that, not the nominal world.**
Fitting the world is the natural thing to write and it wastes the padding twice:
measured on a 1.45:1 world in a 1.75:1 window, 514px of slack on a 1578px
viewport. Fit the bounding box of the bodies plus their blooms plus a margin, and
recompute on resize.

### Three things about this tuning table that are not obvious

**The rest floor is a latency threshold too.** The clearance constant is flagged
above as a threshold rather than a dial; so is the spring rest length. At one
measured setting, moving the floor from **142 to 148 — six pixels — flipped the
secondary population's lean from 8px outward to 49px inward.** Sweep a grid and
print the measurements. Never hand-pick a pair.

**Any change to node radii invalidates the whole tuning.** Shrinking one class's
radii by ~6px took a previously-good pair from hitting both target bands to
hitting neither, and needed an 18-combination re-sweep. Radii and tuning are one
decision, not two.

**The secondary population's targets are a graph property, not a tuning
problem — see SKILL.md §13.** Short version: a degree-1 node hangs outside its
parent by construction, so give each capability two or three links and the inward
lean becomes reachable with the constants exactly as written. Everything below is
still true about the *constants*, and still worth knowing, but do not start here:
fix the graph first, and most of this stops mattering.

**The secondary population's targets fight the degree-based centring, and the
table does not say so.** Centring weight rises with degree, and a capability node
has degree 1–3 by construction where a topic has 5–9 — so degree-centring pushes
the secondary class *outward*, the opposite of the 30–50px inward lean the table
asks for. Both independent builds hit this; one measured 34px outward, the other
38px outward with the constants verbatim.

A degree floor is the obvious lever and it does not work on its own: raising it
buys the spread target and overshoots the lean to −110px, straight into the
table's own "withdrawn into a core of their own" failure row. The two levers that
do work are **the non-topic repulsion-mass multiplier** and **the spring rest
floor** — both global, so the "one web, not two" rule survives. If you cannot hit
both bands, report the numbers rather than inventing a separate force regime for
the class.

---

## 2 · Geometry helpers

```js
// A bowed cubic between two points. k signs the bow; several strands with
// different k separate in the middle and meet at the ends.
function bow(a, b, amt, k = 1) {
  const dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx,dy) || 1;
  const nx = -dy/d, ny = dx/d, o = amt * k;
  return `M${a.x},${a.y} C${a.x+dx*.3+nx*o},${a.y+dy*.3+ny*o} `
       + `${a.x+dx*.7+nx*o},${a.y+dy*.7+ny*o} ${b.x},${b.y}`;
}

// A point along that bow — for hanging things off an edge, or sampling it.
function onBow(a, b, t, amt, k = 1) {
  const dx=b.x-a.x, dy=b.y-a.y, d=Math.hypot(dx,dy)||1;
  const nx=-dy/d*amt*k, ny=dx/d*amt*k, m=1-t;
  const c1x=a.x+dx*.3+nx, c1y=a.y+dy*.3+ny;
  const c2x=a.x+dx*.7+nx, c2y=a.y+dy*.7+ny;
  return { x: m**3*a.x + 3*m*m*t*c1x + 3*m*t*t*c2x + t**3*b.x,
           y: m**3*a.y + 3*m*m*t*c1y + 3*m*t*t*c2y + t**3*b.y };
}
```

Bow amount: `Math.min(80, dist * 0.15)`. Proportional so short edges do not
balloon, capped so long ones do not become semicircles.

---

### One curve, used by every layer that touches it

The wire is evaluated in the vertex shader; the impulse riding it is evaluated in
JavaScript on the traffic canvas. **They must be the same function.** If they are
not, every signal runs beside its wire — up to 20px of daylight at mid-span, which
reads as a loose, cheap-looking graph rather than as a bug.

Use the **quadratic** with one mid-span control point (the form in
`webgl-weft.md` §3), not a cubic: it is cheaper in the shader and there is one
control point to keep in sync instead of two. For the same `bow` a cubic with
controls at 0.3/0.7 bows about **1.5× further**, so the two are not
interchangeable.

The same applies to `bow` itself — one formula, shared. `starter.html` computes it
from edge weight and this file computes it from distance; either is fine, but pick
one and use it in both places.

Verify rather than trust: walk the traffic layer's curve at a few values of `t`
and assert the weft framebuffer has ink within a few device pixels. One builder
shipped the mismatch and found it only while writing up the work.

---

## 3 · The label placer

```js
const gapFor = (r) => Math.max(14, r * 0.34) + 11;   // R1 — hug the core
const placed = [];
const hits = (b) => placed.some(q =>
  b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0);

function label(p, r, main, sub, tier, cls) {
  const g = gapFor(r);
  const w = Math.max(main.length, (sub||'').length) * (tier === 0 ? 8.4 : 6.0);

  // R3 — four sides, in preference order
  const cands = [
    { x: p.x,       y: p.y + g,      a: 'middle', sy: +12 },
    { x: p.x,       y: p.y - g - 11, a: 'middle', sy: -11 },
    { x: p.x + g+6, y: p.y + 4,      a: 'start',  sy: +11 },
    { x: p.x - g-6, y: p.y + 4,      a: 'end',    sy: +11 },
  ];

  for (const c of cands) {
    const x0 = c.a === 'middle' ? c.x - w/2 : c.a === 'start' ? c.x : c.x - w;
    const box = { x0, x1: x0 + w,
                  y0: Math.min(c.y, c.y+c.sy) - 10,
                  y1: Math.max(c.y, c.y+c.sy) + 4 };

    // R2 — tier 2 is hover-only: it never reserves space and never blocks
    if (tier === 2) return emit(c, main, sub, cls);

    if (hits(box)) continue;
    placed.push(box);
    labelRects.push([box.x0, box.y0, box.x1, box.y1]);   // for §5, if needed
    return emit(c, main, sub, cls);
  }
  return '';   // all four blocked → dropped, never shrunk
}
```

Place in tier order (`[...nodes].sort((a,b) => a.tier - b.tier)`) so higher ranks
claim their space first.

**Tier 2 reveal:**

```css
.tier2 text { opacity: 0; transition: opacity .16s ease }
.tier2:hover text, .tier2:focus text { opacity: 1 }
.tier2:hover circle:not(.hit) { filter: brightness(1.5) }
```

Give every node a transparent `.hit` circle of `max(26, r*0.9)` — small bodies
need a target much larger than their ink or they are unhoverable.

---

## 4 · The layer stack

```html
<div class="sky" id="sky">
  <canvas id="weft"></canvas>               <!-- 1: wires + dendrites, WebGL2 -->
  <canvas id="tissue"></canvas>             <!-- 2: bodies, Canvas2D -->
  <canvas id="traffic"></canvas>            <!-- 3: impulses, sparks, heat -->
  <svg class="over">
    <g id="cam">…labels, focus rings, hit targets…</g>   <!-- 4: the reading layer -->
  </svg>
</div>
```

The wiring is the one layer that must not be rebuilt in JavaScript every frame —
it is thousands of curve segments, and doing it on the CPU costs 18.6ms a frame
while dragging. See `webgl-weft.md`. Everything below applies to the Canvas2D
layers and the SVG overlay; the WebGL layer reproduces the same camera in its
vertex shader.

```css
.sky { position: relative; background: var(--ground); overflow: hidden;
       user-select: none; -webkit-user-select: none; }   /* dblclick selects text otherwise */
.sky svg { display: block; width: 100% }
.sky svg.over, .sky canvas { position: absolute; inset: 0;
                             width: 100%; height: 100%; pointer-events: none }
.sky svg.over .nd { pointer-events: auto }               /* only bodies are clickable */
/* never pass desynchronized:true to the WebGL context — it presents out of step
   with the other layers and the wiring visibly flickers */
.hit { fill: transparent; cursor: grab }
```

**One camera drives all four.** SVG gets a transform on `g#cam`; the Canvas2D
layers get the same matrix composed into `setTransform`; the WebGL layer computes
it in the shader. Forget one and that layer slides over a static map.

```js
const camStr = 'translate(' + tx.toFixed(2) + ',' + ty.toFixed(2)
             + ') scale(' + z.toFixed(4) + ')';
for (const g of cams) g.setAttribute('transform', camStr);
for (const l of layers)
  l.ctx.setTransform(dpr*sc*z, 0, 0, dpr*sc*z, dpr*sc*tx, dpr*sc*ty);
```

`sc` is `clientWidth / viewBoxWidth`; recompute it in a `ResizeObserver`.

---

## 5 · Node bodies and decoration

```js
const core = t.r * 0.17 + 2.5;
const coreColour = t.r >= 60 ? 'var(--body-core-hi)'
                 : t.r >= 38 ? 'var(--body-core-mid)'
                 : 'var(--body-core-lo)';

`<g class="nd tier${t.tier}" data-id="${t.id}" tabindex="0">
   ${decoration[t.id]}                                <!-- moves with the body -->
   <circle cx=${x} cy=${y} r=${t.r*1.85} fill="url(#glow)"/>
   <circle cx=${x} cy=${y} r=${core} fill="${coreColour}"/>
   <circle class="hit" cx=${x} cy=${y} r=${Math.max(26, t.r*0.9)}/>
   ${label(...)}
 </g>`
```

**All node-rooted decoration goes inside the group.** Arbor, unformed growth, L2
leaves. If any of it lives in the edge layer it will detach the moment the body
moves, and you will see loose threads hanging in space.

The glow gradient:

```html
<radialGradient id="glow">
  <stop offset="0%"   stop-color="var(--body-core-lo)" stop-opacity=".8"/>
  <stop offset="34%"  stop-color="var(--body-glow)"    stop-opacity=".3"/>
  <stop offset="100%" stop-color="var(--body-glow)"    stop-opacity="0"/>
</radialGradient>
```

A radial gradient fill is cheap. A blurred `filter` is not — see
`performance-and-capability.md`.
