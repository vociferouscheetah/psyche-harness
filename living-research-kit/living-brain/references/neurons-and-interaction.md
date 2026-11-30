# Neurons and interaction

The parts that make it feel alive, and the parts that make it usable. Both are
mostly one canvas loop and one pointer state machine.

---

## 1 · The impulse

### Data

```js
const PRIMARY = strands.filter(q => q.classList.contains('s1'));  // one per edge
const OUT = {};                       // node → [[edgeIndex, direction], …]
PRIMARY.forEach((q, i) => {
  (OUT[q.dataset.a] ||= []).push([i, +1]);
  (OUT[q.dataset.b] ||= []).push([i, -1]);
});

const MAX_SIGNALS = 16;
const signals = [];
```

### Launch and hop

```js
function launch(fromId) {
  const outs = OUT[fromId];
  if (!outs?.length) return;
  const [e, dir] = outs[(Math.random() * outs.length) | 0];
  signals.push({ e, dir, t: 0,
    speed: rand(0.16, 1.55),      // a TENFOLD spread — some crawl, some dart
    hops: 0, life: 1, accent: Math.random() < 0.24 });
}

// on arrival
const arrive = S.dir > 0 ? q.dataset.b : q.dataset.a;
if (Math.random() < 0.26 && launchSprout(arrive, S.life)) continue;   // §3
if (S.hops < 7 && Math.random() < 0.74 - S.hops * 0.07) {
  const [e, dir] = OUT[arrive][(Math.random() * OUT[arrive].length) | 0];
  signals.push({ e, dir, t: 0, speed: S.speed * rand(0.8, 1.25),
                 hops: S.hops + 1, life: S.life * 0.88, accent: S.accent });
}
```

The falling continuation chance is what makes it read as biology: a signal
propagates a few hops through the arbor and dies, rather than looping forever.

### Draw — comet, wash, head

```js
function bezAt(A, B, o, t) {
  const dx=B[0]-A[0], dy=B[1]-A[1], d=Math.hypot(dx,dy)||1;
  const nx=-dy/d*o, ny=dx/d*o, m=1-t;
  const c1x=A[0]+dx*.3+nx, c1y=A[1]+dy*.3+ny;
  const c2x=A[0]+dx*.7+nx, c2y=A[1]+dy*.7+ny;
  return [ m**3*A[0] + 3*m*m*t*c1x + 3*m*t*t*c2x + t**3*B[0],
           m**3*A[1] + 3*m*m*t*c1y + 3*m*t*t*c2y + t**3*B[1] ];
}

// 1. THE WIRE LIGHTS UNDER THE IMPULSE — brightest mid-traverse, fading at
//    both ends, so you see which connection is carrying before the head
//    arrives and just after it has gone. One extra stroke per live signal.
const wash = Math.sin(Math.PI * S.t) * 0.34 * S.life;
if (wash > 0.01) strokeWholeStrand(rgb, wash);

// 2. THE TRAIL — a comet, not a dash
const TAIL = 0.34, N = 16;
for (let k = 0; k < N; k++) {
  const t1 = S.t - TAIL*(k+1)/N, t2 = S.t - TAIL*k/N;
  if (t2 <= 0) break;
  const P1 = bezAt(A, B, o, Math.max(0,t1)), P2 = bezAt(A, B, o, Math.min(1,t2));
  const a = Math.pow(1 - k/N, 1.7) * 0.9 * S.life;   // gentle falloff
  g.beginPath(); g.moveTo(P1[0],P1[1]); g.lineTo(P2[0],P2[1]);
  g.strokeStyle = `rgba(${rgb},${a})`;
  g.lineWidth = 0.8 + 1.5 * (1 - k/N);
  g.stroke();
}

// 3. THE HEAD — a small radial, in the HOT colour
const H = bezAt(A, B, o, Math.min(1, S.t));
const gr = g.createRadialGradient(H[0],H[1],0,H[0],H[1],7);
gr.addColorStop(0, `rgba(${hot},${0.95*S.life})`);
gr.addColorStop(1, `rgba(${rgb},0)`);
g.fillStyle = gr; g.beginPath(); g.arc(H[0],H[1],7,0,6.2832); g.fill();
```

Draw with `globalCompositeOperation = 'lighter'` on a dark ground — signals
crossing should sum, not occlude. On a light theme use `source-over` and lower
the alphas.

### What NOT to do

**Do not light a wavefront.** Illuminating every edge at hop-distance *k* from a
source, simultaneously, is a flash — a whole shell of the graph going bright
together. It reads as a strobe, not a nerve. Measured, it also put fourteen times
more light on screen than the travelling version.

---

## 2 · Sparks

```js
const sparks = [], MAX_SPARKS = 14;

function tryArc(fromPt, nodeId) {
  if (sparks.length >= MAX_SPARKS) return;
  const cand = BY_NODE[nodeId];
  if (!cand || cand.length < 2) return;
  const q  = cand[(Math.random() * cand.length) | 0];
  const to = pointOnStrand(q, rand(0.08, 0.55));
  const d  = Math.hypot(to[0]-fromPt[0], to[1]-fromPt[1]);
  if (d < 14 || d > 150) return;      // invisible / reads as a stray line
  sparks.push({ x1:fromPt[0], y1:fromPt[1], x2:to[0], y2:to[1], life: 1,
                j: [rand(-1,1), rand(-1,1), rand(-1,1)], hot: Math.random() < 0.4 });
}

function drawSparks(g, dt) {
  for (let i = sparks.length - 1; i >= 0; i--) {
    const k = sparks[i];
    k.life -= dt * rand(4.5, 8.5);            // gone in ~a fifth of a second
    if (k.life <= 0) { sparks.splice(i,1); continue; }
    const dx=k.x2-k.x1, dy=k.y2-k.y1, d=Math.hypot(dx,dy)||1;
    const nx=-dy/d, ny=dx/d;
    g.beginPath(); g.moveTo(k.x1,k.y1);
    for (let n = 1; n <= 3; n++) {
      const t = n/4;
      const o = k.j[n-1] * (1 - Math.abs(t-0.5)*2) * d * 0.26;   // bows in the middle
      g.lineTo(k.x1+dx*t+nx*o, k.y1+dy*t+ny*o);
    }
    g.lineTo(k.x2,k.y2);
    g.strokeStyle = `rgba(${k.hot ? SPARK_HOT : SIGNAL_HOT},${0.85*k.life})`;
    g.lineWidth = 0.7 + 1.3 * k.life;
    g.stroke();
  }
}
```

Fire from a travelling impulse at `p ≈ dt * 2.2`. This is the one element where a
near-white core is correct — it is a discharge, not tissue.

---

## 3 · Unformed growth

Full generator in SKILL.md §7.3. The parts that matter here:

**Remember each sprout's trunk** as a quadratic so signals can follow it. Store
it per body — this becomes `GROWTH[nodeId].seg`, which §3b builds on:

```js
GROWTH[nodeId] = { seg: trunks, runs: chains, accent: isSecondary };
//                 [[x0,y0, cx,cy, x1,y1], …]
```

**Offset by the node's live displacement** when drawing a signal on one, or it
will detach the moment the body is dragged:

```js
const qAt = (S, t) => {
  const q = S.sp, o = off[S.node] || [0,0], m = 1-t;
  return [ m*m*(q[0]+o[0]) + 2*m*t*(q[2]+o[0]) + t*t*(q[4]+o[0]),
           m*m*(q[1]+o[1]) + 2*m*t*(q[3]+o[1]) + t*t*(q[5]+o[1]) ];
};
```

**Flare at the tip.** A signal that reaches the end of a sprout finds nothing
there — that is the point of the whole element, so show it:

```js
const tipFlare = Math.max(0, (S.t - 0.74) / 0.26);
const rad = 4 + 7 * tipFlare;
```

Then delete the signal. Nothing arrives; nothing continues.

---

## 3b · Tip sparks — the crackle at the growing edge

The single element that most changed how the reference map reads. Impulses on
the wires say "these two subjects are related". Sparks on the **unformed stubs**
say something better: *this is where the thinking is still happening.* Get the
distribution right and the map stops looking like a diagram with animation on it.

The code below assumes §3's sprout data has been organised per body. One
structure, built once at generation time:

```js
GROWTH[nodeId] = {
  seg:    [[x0,y0, cx,cy, x1,y1], …],   // every quadratic segment on this body
  runs:   [[3, 7, 12], …],              // root→tip chains, as indices into seg
  accent: false,                        // true for the secondary class (§1.6)
};
const GROWABLE = Object.keys(NODES).filter(k => GROWTH[k] && GROWTH[k].runs.length);
```

`runs` is the part that matters: a signal walks a chain segment by segment, so
the last index of a run is a **tip** — a place the map reaches and nothing
answers. Everything below is about making those tips behave.

Four properties, each of which was wrong at least once.

### A · Sparks, not journeys

A charge going into a stub is a jolt. Nothing should crawl.

```js
signals.push({
  run, node: nodeId, k: 0, t: 0,
  // Floor high enough that no spark reads as slow; a fifth of them go several
  // times faster again so the field crackles unevenly instead of ticking.
  speed: rand(7, 22) * (Math.random() < 0.22 ? rand(1.8, 3.2) : 1),
  accent: !!GROWTH[nodeId].accent,
  life: rand(0.65, 1.1),
});
```

At those speeds a fixed-length trail is a dot on the slow ones and a smear on the
fast ones. **Scale the trail to the travel:**

```js
const TAILS = Math.min(0.6, 0.14 + S.speed * 0.022), NS = 12;
```

### B · Bursts, not a metronome

A spark every ~41ms forever reads as a **loop**, no matter how random each
individual pick is. The eye locks onto the rate, not the positions. Tissue is
quiet and then busy.

Run the timer as a two-state cycle — a readable pause, then a rattle:

```js
let nextTwitch = 0.2, burstLeft = 0, burstNode = null;

nextTwitch -= dt;
if (nextTwitch <= 0) {
  if (burstLeft > 0) {
    burstLeft--;
    // mostly the body that STARTED the burst, so the run reads as that body
    // thinking rather than as scatter across the map
    const id = (Math.random() < 0.68 && burstNode) ? burstNode : rimPick();
    const runs = GROWTH[id].runs, r = runs[(Math.random()*runs.length)|0];
    heat.set(id + ':' + r[r.length - 1], rand(0.35, 1.3));
    nextTwitch = rand(0.012, 0.085);          // rattle
  } else {
    burstNode = rimPick();
    // squared random: usually a few, occasionally a long crackle
    burstLeft = 3 + ((Math.random() * Math.random() * 14) | 0);
    nextTwitch = rand(0.1, 0.52);             // the pause that makes it read
  }
}
```

Replayed over ten minutes that yields **~10 sparks/sec in bursts of ~6, with a
~0.6s pause between them** — against ~24/sec for the flat timer it replaced. Less
total activity, and it reads as far more alive.

> Simulate the timer offline before you tune it in the browser. It is pure
> arithmetic — a twenty-line replay tells you the rate, the mean burst and the
> mean gap in a second, and saves a dozen reload-and-squint cycles.

### B2 · Two corrections to the numbers above

**The quoted pause and the quoted code describe different quantities, and both
are right.** `rand(0.1, 0.52)` has a mean of 0.31s and a 10-minute replay
measures 0.30–0.31s — that is the **pause**. The ~0.6s figure is the **cycle**,
pause plus rattle, which is the interval a viewer actually perceives. Two
independent replays agree on both. Say which you mean; the rate and the burst
length reproduce either way. Re-measure rather than tuning
toward a number from someone else's graph; the rim share in §C is
distribution-dependent in the same way, and 66%/4.5× on one graph is as correct as
73%/5.0× on another.

**Do not run traffic off the seeded layout generator.** The layout must be
reproducible — same composition every reload — but traffic gains nothing from it,
and a single stream driving many correlated decisions a near-constant number of
draws apart puts the rare events on a lattice. Measured on one build: **26 accent
events in one 15-second window and 0 in the next, from the same seed.** Seed the
layout and the arbor; give traffic `Math.random()`.

---

### C · The edge thinks hardest

Growth happens where the network is still open. A body out on the rim with few
links has the most unformed stubs and is the one that should be firing into the
dark; the crowded middle is settled, and settled things do not spark.

Weight the pick by distance from the centre of mass. Build the pool **once** as a
flat array, so a weighted pick is a single index — this runs dozens of times a
second:

```js
const RIMPOOL = (() => {
  const ks = Object.keys(NODES);
  let cx = 0, cy = 0;
  for (const k of ks) { cx += NODES[k][0]; cy += NODES[k][1]; }
  cx /= ks.length; cy /= ks.length;
  let far = 1;
  for (const k of ks) {
    const d = Math.hypot(NODES[k][0]-cx, NODES[k][1]-cy);
    if (d > far) far = d;
  }
  const pool = [];
  for (const k of GROWABLE) {
    if (GROWTH[k].accent) continue;              // secondary class — see D
    const d = Math.hypot(NODES[k][0]-cx, NODES[k][1]-cy) / far;
    const w = 1 + Math.round(26 * Math.pow(d, 3.0));
    for (let i = 0; i < w; i++) pool.push(k);
  }
  return pool.length ? pool : GROWABLE;
})();
```

Weights run 1 at the centre to 27 at the rim. That does **not** mean a rim body
fires 27× as often — most rim bodies are not at the extreme. Measured on the
reference graph:

| exponent / multiplier | outer half's share | per body |
|---|---|---|
| `15·d^2.2` | 65% | 3.4× |
| **`26·d^3.0`** | **73%** | **5.0×** |
| `40·d^3.0` | 76% | 5.8× |

`26·d³` is the sweet spot: unmistakably busier at the edge, without the middle
going dead. **Report the per-body ratio, not the weight range** — the weight range
flatters the effect by about 5×, and quoting it is how you talk yourself into a
gradient you did not build.

### D · The secondary class barely sparks at all

A skill is a settled thing. It does not have half-formed edges the way a subject
does, so stub activity on it should be an **event, not a texture**.

Capability is ~36% of the bodies in the reference build. Left in the weighted
pool it would take roughly that share of the sparks, and the accent hue would
stop reading as a different kind of thing. Take it out of the pool entirely and
give it one rare draw:

```js
const ACCENTPOOL = GROWABLE.filter(k => GROWTH[k].accent);
const rimPick = () => (Math.random() < 0.05 && ACCENTPOOL.length)
  ? ACCENTPOOL[(Math.random() * ACCENTPOOL.length) | 0]
  : RIMPOOL[(Math.random() * RIMPOOL.length) | 0];
```

One spark in twenty. Enough that the secondary class is visibly alive; rare
enough that each one is an event. See theming.md rule 1b.

### E · The heat map, and why tips are lit by traffic

Never light a tip by default. Keep one decaying map of "what was just fired at",
keyed `"<nodeId>:<segmentIndex>"`, and draw *only* those bright:

```js
const heat = new Map();                  // id:seg -> 0..~1.9

for (const [k, v] of heat) {
  const nv = v - 0.82/60;                // ~1.2s to cool
  if (nv <= 0.02) { heat.delete(k); continue; }
  heat.set(k, nv);
  // …stroke this segment at min(0.92, 0.86*nv), width 1.0 + 1.5*min(1,nv)
  if (nv > 0.3) { /* bloom at the tip, radius 3 + 7*min(1,nv) */ }
}
```

A signal that reaches the **end** of a chain has nowhere to go, so it does not
just stop — it dumps its charge:

```js
heat.set(S.node + ':' + S.run[S.k], 1.85);      // >1 on purpose: a real flare
signals.splice(i, 1);
if (Math.random() < 0.78 && signals.length < MAX_SIGNALS) launchSprout(S.node, S.life*0.85);
```

That kick to a sibling stub is what makes a lit tip read as *thinking* rather
than as a single arrow arriving.

Everything not in `heat` sits at a low, slowly-breathing hum — batched by
quantised alpha, never per-segment strokes. See performance-and-capability.md.

### The three settings people get wrong

1. **Too even.** A flat timer. Fix with §B, not with more randomness in the pick.
2. **Too uniform in space.** Sparks spread evenly over every body, so the map has
   one texture everywhere and says nothing about where growth is. Fix with §C.
3. **Too much secondary hue.** Fix with §D. This one is usually invisible to the
   person who built it and obvious to everyone else.

---

## 4 · The pointer state machine

```js
let lastTap = { id: null, t: 0 };
let armed = null, captured = false, down = null;
let dragging = null, panning = null, moved = 0;

sky.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.nd');
  const id = g?.dataset.id ?? null;
  moved = 0; captured = false; down = [e.clientX, e.clientY];

  if (id) {
    const t = performance.now();
    if (lastTap.id === id && t - lastTap.t < 500) {     // the second press
      lastTap = { id: null, t: 0 }; armed = null; dragging = null; down = null;
      setFocus(id === focus ? null : id);
      return;
    }
    lastTap = { id, t };
    armed = { kind: 'node', id, el: g };                // armed, NOT dragging
  } else {
    lastTap = { id: null, t: 0 };
    armed = { kind: 'pan' };
  }
  // NO setPointerCapture here — see below
});

sky.addEventListener('pointermove', (e) => {
  if (armed && !captured && down) {
    if (Math.abs(e.clientX-down[0]) + Math.abs(e.clientY-down[1]) < 4) return;
    captured = true;
    sky.setPointerCapture(e.pointerId);                 // only now
    if (armed.kind === 'node') { dragging = armed.id; armed.el.classList.add('held'); }
    else { panning = [...]; sky.style.cursor = 'grabbing'; }
  }
  …
});
```

### Why capture is deferred

`setPointerCapture` **retargets every subsequent event to the capturing
element**. Capture on `pointerdown` and the browser's own `click` and `dblclick`
fire with `target = container` — they never reach the node, and opening a body
becomes impossible with a real mouse.

Capture exists so a *drag* keeps tracking when the cursor leaves the element.
Nothing is being dragged until something has moved. Arm on down, capture on the
first movement past ~4px, and a press-release pair never touches capture at all.

### Two paths to open

Support both. The native `dblclick` (which works once capture is deferred) and
the manual double-press above, which also covers touch. Whichever fires first
wins; the second is a no-op because it toggles to the same id.

---

## 5 · Wheel zoom

```js
const ZMIN = 0.42, ZMAX = 3.4;
sky.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r  = sky.getBoundingClientRect();
  const px = (e.clientX - r.left)/r.width  * VW;
  const py = (e.clientY - r.top )/r.height * VH;
  const world = [(px - cam.tx)/cam.z, (py - cam.ty)/cam.z];
  const z2 = Math.max(ZMIN, Math.min(ZMAX, cam.z * Math.pow(0.9988, e.deltaY)));
  cam.z = want.z = z2;
  cam.tx = want.tx = px - world[0] * z2;
  cam.ty = want.ty = py - world[1] * z2;
}, { passive: false });
```

Keeping the world point under the cursor is what makes zoom feel like leaning in
rather than the map jumping. `Math.pow(base, deltaY)` is symmetric in and out;
adding a constant is not.

`{ passive: false }` is required or `preventDefault` is ignored and the page
scrolls.

---

## 6 · Elastic drag

```js
const MAXPULL = 300;
let motion = 1;                        // the frame budget — see performance.md

function relax(dt) {
  if (focus) { easeTowardRingTargets(dt); return; }     // springs YIELD when open
  if (!dragging && motion < 0.05) { motion = 0; return; }   // settled: do nothing

  const k = Math.min(0.5, dt * 5.2);
  for (const q of strands) {
    const a = q.dataset.a, b = q.dataset.b, rest = REST[a+'|'+b];
    const A = at(a), B = at(b);
    const dx=B[0]-A[0], dy=B[1]-A[1], d=Math.hypot(dx,dy)||1;
    const f = (d - rest) * k * 0.06, fx = dx/d*f, fy = dy/d*f;
    if (a !== dragging) { off[a][0] += fx; off[a][1] += fy; }
    if (b !== dragging) { off[b][0] -= fx; off[b][1] -= fy; }
  }
  let m = 0;
  for (const id in off) {
    if (id === dragging) continue;
    const bx = off[id][0], by = off[id][1];
    // Per FRAME, so state the rate per second: 0.992^60 = 0.62, i.e. 38% of the
    // displacement gone every second and home in three or four. Not "about a
    // minute" -- that claim appeared here for a long time and sends people
    // hunting a bug that is not there. And write it per-second (SKILL.md §11.3
    // trap 5) or it is a different physics at 60fps and at 120.
    const keep = Math.pow(0.992, dt * 60);
    off[id][0] *= keep; off[id][1] *= keep;
    m += Math.abs(off[id][0]-bx) + Math.abs(off[id][1]-by);
  }
  motion = dragging ? 1 : m;
}
```

**Soft limit on the pull:**

```js
const d = Math.hypot(dx, dy);
if (d > MAXPULL) { const t = MAXPULL + (d - MAXPULL) * 0.22; dx *= t/d; dy *= t/d; }
```

**Light the first ring while held.** Index adjacency once — `BY_NODE[id] →
strands` — rather than scanning every strand each frame, then redraw just those
on the impulse canvas at a low alpha, easing in and out with the grab.

**Rebuild edge geometry from live positions** while anything is moving, or the
body moves and the wiring stays behind:

```js
function refreshEdges() {
  for (const q of strands) {
    const A = at(q.dataset.a), B = at(q.dataset.b), o = +q.dataset.bow;
    …q.setAttribute('d', …);
  }
}
```

Gate it on `motion > 0.02 || dragging || focusMoving`. At rest it must not run.

---

## 7 · Depth

```js
function setFocus(id) {
  focus = id;
  sky.dataset.focus = id || '';         // a CSS hook and an observability hook
  if (!id) {
    want.z = Z0; want.tx = W/2*(1-Z0); want.ty = H/2*(1-Z0);
    for (const k in tgt) tgt[k] = [0, 0];
    nds.forEach(n => n.classList.remove('far','near','open'));
    return;
  }
  const [fx, fy] = HOME[id];
  const nb = (ADJ[id] || []).filter(n => HOME[n]);

  tgt[id] = [W/2 - fx, H/2 - fy];                       // opened body → centre
  const RX = Math.min(430, W*0.39), RY = Math.min(285, H*0.34);
  nb.forEach((n, i) => {                                 // links → a ring
    const a = -Math.PI/2 + (i / nb.length) * Math.PI*2;
    tgt[n] = [W/2 + Math.cos(a)*RX - HOME[n][0],
              H/2 + Math.sin(a)*RY - HOME[n][1]];
  });
  const near = new Set(nb);
  for (const k in tgt) {                                 // everything else → out
    if (k === id || near.has(k)) continue;
    const dx = HOME[k][0]-fx, dy = HOME[k][1]-fy, d = Math.hypot(dx,dy)||1;
    tgt[k] = [(dx/d)*W*0.62 + W/2 - HOME[k][0],
              (dy/d)*H*0.62 + H/2 - HOME[k][1]];
  }
  want.z = 1.30;
  want.tx = W/2*(1 - want.z); want.ty = H/2*(1 - want.z);   // ZOOM ABOUT CENTRE
  sky.classList.add('zoomed');
  nds.forEach(n => {
    const nid = n.dataset.id;
    n.classList.toggle('open', nid === id);
    n.classList.toggle('near', near.has(nid));
    n.classList.toggle('far',  nid !== id && !near.has(nid));
  });
}
```

```css
.nd.far { opacity: .16; transition: opacity .3s }
.nd.near text, .nd.open text { opacity: 1 !important }
.l2 { opacity: 0; transition: opacity .35s ease .12s; pointer-events: none }
.nd.open .l2, .nd.near .l2 { opacity: .85 }
.sky.zoomed svg[aria-hidden] .cam > g { opacity: .13; transition: opacity .35s }
```

### Three things that will break this

1. **Zoom about the centre, not the origin.** `scale(1.3)` with no translate
   pushes everything 30% down-right and the ring lands off the glass. Set
   `tx = W/2*(1-z)`.
2. **The springs must yield while a body is open.** The ring is the authority
   there. If `relax()` runs its spring pass unconditionally it will haul the ring
   back in as fast as the fan pushes it out.
3. **A re-layout beats a magnification.** Because the *layout* opens the body,
   the camera barely moves, so labels stay their designed size and the
   counter-scaling problem never arises.

Close on a single click on the void, or Escape.
