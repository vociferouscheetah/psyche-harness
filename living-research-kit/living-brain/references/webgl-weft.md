# The weft — wires and dendrites on the GPU

The single most important performance decision in a living brain. Get it right
and the map holds its refresh rate while you haul a body around at full zoom;
get it wrong and no amount of tuning elsewhere will save it.

Working code is in `starter.html` §5. This file is the reasoning.

---

## 1 · The problem, stated exactly

A living brain has two layers made of thousands of small curved strokes:

- **wires** — one bundle per connection, two or three strands each, each strand
  a curve sampled into ~15 segments
- **dendrites** — the unformed reach, several thousand short quadratics

At a realistic size that is **ten thousand or so path segments, every frame.**

In Canvas2D you must rebuild all of it every frame. `Path2D` has nowhere to keep
geometry between frames, so each frame walks every edge, evaluates every sample,
and issues the calls again. That work is **CPU**, and CPU does not care how fast
your graphics card is.

Measure it and the shape of the problem is unmistakable:

| | frame | JS (CPU) | rasterisation |
|---|---|---|---|
| Canvas2D, dragging a body | 33.3ms | **18.6ms** | 14.7ms |

**18.6ms of JavaScript caps the frame at 54fps on any machine ever built.** You
cannot buy your way out of it and you cannot optimise the drawing calls out of
it, because the cost is in *constructing* the geometry, not in filling pixels.

## 2 · The insight

**The geometry never changes shape. It only ever moves.**

A wire is a curve between two bodies. A dendrite is a fixed spray attached to
one body. When you drag something, nothing is re-*shaped* — a body moves, and
everything anchored to it moves with it.

So: upload all of it once, and let the vertex shader do the moving.

Give every vertex the **index of the body it belongs to**. Pass the current
offsets as a small uniform array. The shader adds them. A frame becomes:

```js
for (let i = 0; i < N.length; i++) {
  pos[i*2] = node[i].x + off[i][0];
  pos[i*2+1] = node[i].y + off[i][1];
}
gl.uniform2fv(uPos, pos);      // 59 vec2 — a few hundred bytes
gl.drawElements(...);           // one call for every wire in the map
```

Two uniform arrays and two draw calls. **Dragging rebuilds nothing.**

| | frame | JS (CPU) |
|---|---|---|
| Canvas2D | 33.3ms | 18.6ms |
| WebGL weft | 8.4ms | **0.03ms for the whole layer** |

## 3 · How the geometry is expressed

### Wires — the shader evaluates the curve

A wire's endpoints move, so the curve cannot be baked. Instead each vertex
carries the two body indices and a parameter `t` along the curve, and the vertex
shader evaluates the quadratic from the two live positions:

```glsl
in vec4 a0;   /* idxA, idxB, t, side */
in vec4 a1;   /* strand, strandCount, bow, populationFlag */

vec2 curve(vec2 A, vec2 B, float bow, float s, float n, float t) {
  vec2 d = B - A; float len = max(length(d), 1.0);
  vec2 nrm = vec2(-d.y, d.x) / len;
  vec2 c = A + d*0.5 + nrm*bow;              /* the control point */
  float m = 1.0 - t;
  vec2 p = m*m*A + 2.0*m*t*c + t*t*B;
  float env = pow(max(sin(3.14159*t), 0.0), 0.7);
  return p + nrm * env * (s - (n-1.0)*0.5) * 3.4;   /* strands spread mid-span */
}
```

The `env` term is what makes a bundle read as a bundle: strands converge at both
terminals and separate through the middle.

### Dendrites — baked position and tangent, one index

A dendrite's shape is fixed, so bake the points on the CPU at build time and give
each vertex only its body index:

```glsl
in vec4 b0;   /* x, y at rest · side · generation */
in vec4 b1;   /* tangent x, tangent y · phase · populationFlag */
in float b2;  /* body index */

vec2 p = b0.xy + uOff[int(b2)];
```

That is the whole displacement. It costs one array lookup and an add.

### Both are ribbons, not lines

`gl.LINES` gives you one-pixel lines with no width control and no antialiasing
worth having. Expand each sample into two vertices offset along the curve's
normal, and emit triangles:

```js
const ribbon = (out, base, points) => {
  for (let i = 0; i < points - 1; i++) {
    const o = base + i * 2;
    out.push(o, o+1, o+2, o+1, o+3, o+2);
  }
};
```

Antialias in the fragment shader by carrying a signed distance across the ribbon
and fading the last half pixel:

```glsl
float cover = clamp(vHalf + 0.5 - abs(vEdge), 0.0, 1.0);
float a = vCol.a * cover;
frag = vec4(vCol.rgb * a, a);      /* premultiplied */
```

## 4 · Four things that will bite you

**Premultiplied alpha.** A WebGL canvas is premultiplied by default. Output
`vec4(rgb * a, a)` and blend with `gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)`.
Get this wrong and everything is washed out or has dark fringes.

**Never pass `desynchronized: true`.** It is a low-latency hint that lets a
canvas present outside the normal compositing path. In a stack of layers it lets
this one be shown a beat out of step with the others, and what that looks like is
the wires and dendrites flickering against everything above them. It is right for
stylus ink and wrong here.

**Sub-pixel strokes should fade, not thin.** Below one device pixel a line
shimmers as the camera moves. Hold the width at one pixel and carry the loss in
alpha:

```glsl
float wpx = width * uCam.z * uDpr;
float aScale = min(wpx, 1.0);
wpx = max(wpx, 1.0);
```

**Match the Canvas2D transform exactly.** The other layers use
`setTransform(z*dpr, 0, 0, z*dpr, tx*z*dpr, ty*z*dpr)`, so a world point lands at
`(p + camT) * z * dpr`. Reproduce that in the shader or the layers drift apart:

```glsl
vec2 toDev(vec2 w){ return (w + uCam.xy) * uCam.z * uDpr; }
vec4 toClip(vec2 d){ vec2 v = uView * uDpr; vec2 c = (d/v)*2.0 - 1.0;
                     return vec4(c.x, -c.y, 0.0, 1.0); }
```

**The uniform array has a node ceiling.** `uniform vec2 uPos[N]` plus
`uniform vec2 uOff[N]` costs `2N` vectors, and `MAX_VERTEX_UNIFORM_VECTORS` is
**256** on the WebGL2 floor. With the camera uniforms that caps N at roughly
**120 bodies** on a conforming minimum implementation — comfortable for a normal
map, and well below the "a few hundred nodes" scale discussed elsewhere. Query it
at startup and switch to a data texture or a UBO above the limit rather than
finding out on someone else's laptop:

```js
const cap = (gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) - 8) >> 1;
```

**The curve here is the contract, not just this layer's implementation.** The
impulse riding a wire is drawn in JavaScript on another canvas, and it must
evaluate the identical function — same quadratic, same single mid-span control,
same `bow`. A cubic with controls at 0.3/0.7 bows about 1.5× further for the same
`bow` value, so a layer built from a different reference will disagree by up to
20px at mid-span. That looks like a loose graph, not like a bug.

## 5 · What stays on Canvas2D, and why

Not everything belongs on the GPU. Measure before moving anything.

**Bodies stay.** They are few, they are intricate, and they measure at the noise
floor of a layer-by-layer sweep. Reproducing a membrane, its cytoskeleton, its
vesicles and its nucleus in shaders is a great deal of work for nothing.

**Traffic stays.** It is genuinely dynamic — signals spawn and die — so there is
no static geometry to upload. Control its cost with culling and screen-space
caps instead (SKILL.md §11).

**Moving a layer to the GPU does not reduce fill.** It is the same pixels through
a different door. Only move a layer to escape *CPU* cost from rebuilding
geometry. If a layer is expensive because it covers a lot of screen, a shader
will not help — draw fewer pixels instead.

## 6 · If WebGL2 is unavailable

Return null from your renderer's constructor and keep a Canvas2D path for the
same two layers. Do not build a hybrid that uses some of each: two paths that
are supposed to agree will drift, and the difference always shows up as
something subtle and maddening — a layer half a pixel out, or a shade dimmer.
One path or the other, chosen once at startup.
