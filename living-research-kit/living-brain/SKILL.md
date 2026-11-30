---
name: living-brain
description: Build a "living brain" — an interactive neural map of a personal markdown library, where topics are bodies sized by real knowledge, connections are derived from shared notes, impulses travel the wires, and unformed dendrites reach into what has not been learned yet. Use when someone wants to visualise a vault, knowledge base, research archive, or second brain as an explorable organism rather than a file tree or a static graph. Begins by asking the owner four questions — what to call it, two colours, where the markdown is and what to exclude, and what they are working on right now — then builds. Includes a runnable single-file starter.
---

# Living Brain

A map of what someone actually knows, drawn as nervous tissue.

Not a file tree, not a force-directed dump of every note. A small number of
**topic bodies** sized by how much real knowledge sits behind them, wired by
**connections derived from evidence**, with **impulses travelling the wires** and
**unformed dendrites reaching into the dark** where nothing has been learned yet.
You can zoom it, pan it, pull a body out of the crowd to read around it, and open
one to see its own ring of links.

This skill is the full recipe: data model, layout maths, render stack,
interaction model, theme system, performance budget, and the specific mistakes
that cost real time the first time it was built.

---

## The running example

Everything below uses one imaginary library so the examples stay concrete. A
person who cooks seriously, runs long distances, and is writing a novel. Their
vault has roughly 700 markdown files accumulated over four years — recipe notes,
training logs, book clippings, half-finished chapters, and a lot of things filed
nowhere in particular.

Substitute your own domains freely. The method does not care whether the topics
are *Fermentation* and *Marathon Training* or *Tax Law* and *Rust Async*.

---

## Contents

| | |
|---|---|
| **§0** | **Ask before you build** — the four questions |
| **§1** | The six ideas that make it work |
| **§2** | What you need before you start |
| **§3** | Build order — seven phases, each shippable |
| **§4** | The data model |
| **§5** | Layout |
| **§6** | The render stack — four layers, wires on the GPU |
| **§7** | Neurons — impulses, arcs, unformed growth, tip sparks |
| **§8** | Interaction — zoom, pan, elastic drag, depth |
| **§9** | Capability toggles (skills on/off) |
| **§10** | Theming |
| **§11** | Performance budget |
| **§12** | Verification — how to not ship a lie |
| **§13** | Pitfalls that will bite you |
| **§14** | What to do first |

Deeper material lives beside this file:

**Four of these run. Use them rather than rewriting them** — every one exists
because four independent builds each wrote their own version and each lost
15–20 minutes to it.

- `references/starter.html` — **a complete living brain in one file.** Open it in
  a browser. Fake data, no build step, no dependencies: wires, dendrites,
  traffic, drag with tension, double-click to open. Start here.
- `references/extract.py` — **the whole data pipeline.** Edit the CONFIG block at
  the top, run it, get the JSON the renderer loads. `--seed` proposes topic
  queries from the corpus; `--check` prints the diagnostics and stops. It refuses
  to build on a duplicated topic list. Every rule in §4 is enforced structurally
  here rather than left to you to remember.
- `references/verify.mjs` — **the twelve checks**, driven through CDP with real
  input events. `node verify.mjs <url> --vault <path> --exclude private`. This is
  the definition of done.
- `references/palette.js` — **two hues in, fourteen tokens out**, with the
  contrast audit and the hue-separation warning built in. `node palette.js teal
  coral`.
- `references/webgl-weft.md` — why the wires belong on the GPU, the shader
  design, and the four things that will bite you
- `references/data-model.md` — extracting topics and edges, with working code
- `references/layout-and-render.md` — the force pass, spacing conventions, contact resolution, tuning tables, label placer, layer stack
- `references/neurons-and-interaction.md` — impulses, sparks, growth, the tip-spark system, pointer state machine, depth
- `references/theming.md` — the two-colour contract and five complete palettes
- `references/performance-and-capability.md` — cost model, verification harnesses, the skills on/off design

---

## §0 · Ask before you build

**Do this first — before reading further, before touching their files, before
writing a line of code.** Four questions. Ask them together in one message and
offer the defaults, so someone who does not care can say "all defaults" and be
done in one exchange.

### 1 · What should it be called?

The map wears a name in the corner and it should sound like its owner, not like
software. Ask for a word that fits how they think about their own mind — a place,
a creature, a word from another language, a private joke. If they have no
opinion, call it **Living Brain** and move on. Do not spend a second exchange on
this.

### 2 · Two colours — one for their notes, one for their tools

The whole palette derives from two hues (§10). One is the **library** population:
the topics that come out of their markdown. The other is the **capability**
population: skills, tools, scripts — whatever the machine can do on their behalf.

Offer concrete pairs rather than asking for hex codes:

| library | capability | reads as |
|---|---|---|
| green | violet | growth against machinery |
| blue | amber | cool knowledge, warm tools |
| white | red | stark and high contrast — what `starter.html` ships with |
| teal | coral | soft, low glare, easy at night |

Anything they name is fine. Take the two hues and generate the other twelve
tokens from them (§10). Do not ask them to pick fourteen colours. Only two of the
five worked palettes in `references/theming.md` match the pairs above, so expect
to derive most of them; check the body text against the ground for 12:1 or better
and you are done.

**If they have no capability files at all** — no skills directory, no tool
manifest, no assistant memory — the two-colour contract still has to hold, because
a map with one population in it has no reason to have two hues. Derive the second
population from their project code (the scripts and entry points they actually
run), or invent a plausible roster of five to ten tools and say plainly that you
invented it. Do not quietly drop to one colour: the contrast between *what I know*
and *what I can do* is half of what the map is for.

### 3 · Where is the markdown, and what should stay out of it?

Ask for the path. Then — and this matters more — ask what to **exclude**. Almost
everybody has a directory they would not want on a screen: journals, client work,
medical notes, drafts they are embarrassed by. Get that list *before* the first
render. Retrofitting it after they have seen something private in front of them
is a bad first impression and an avoidable one.

Then ask whether anything outside the vault belongs in the map: code
repositories, a folder of downloaded papers, an exported chat archive, a
scratchpad of half-written scripts.

### 4 · What are they actually working on right now?

**This is the question that makes the map theirs.** Ask for the three to eight
projects that occupy them at the moment — the things they would name if a friend
asked what they were up to.

Those become the **heaviest bodies**, the tier-0 poles that anchor the whole
composition (§4.1). A map built only from topic queries reads as an inventory of
a hard drive. A map with the person's live projects as its poles reads as a
portrait of their attention. The difference is visible in the first static draft
and it is the highest-value input you will get from them.

If they name a project with no markdown behind it, keep it and let its mass be
small. An empty pole is honest — it says *you have started this and not written
about it yet*, which is worth seeing.

### If the library is small

Every number in this document came from a 350–700 note library with four or more
projects. Plenty of people have a third of that, and several headline figures are
simply wrong at that size. Measured on a 138-note, two-project library:

| the document says | at ~150 notes |
|---|---|
| 15–35 topics | **6–10.** That library honestly held eight. Padding the list to reach fifteen is the §1.1 lie in a new costume. |
| `MIN_OVERLAP` 2 for a small library | **3.** At 2 an eight-topic graph came out nearly complete. |
| ~90% library / ~10% capability | **arithmetically impossible.** Eight topics and two projects with even a five-tool roster is 33% capability by body count. Treat 90/10 as a large-library observation; the split that matters is the one *in motion* (§7.5), and that holds at any size. |
| the ~40 edge cap | **never binds.** Inert below about 40 notes per topic. |
| the label collision placer | **never fires.** Zero labels dropped across 17 bodies. Build it anyway — it is cheap — but do not tune it. |
| §11.2's budget table | **not a pass/fail gate.** At 17 bodies the frame is entirely raster-bound; report the JS number, which is resolution-independent, and ignore the frame rate under a software rasteriser. |

One structural collapse to watch: §4.4 says to pin one body from each *kind of
work* as a pole, and §0.4 says the person's live projects are the tier-0 anchors.
With exactly two projects those become the same decision, and the map's axis
becomes a statement about projects rather than about the shape of what they know.
That can be exactly right — on the test library, its two live projects
genuinely were the two halves of a life — but choose it deliberately.

And if you invented the capability roster (§0.2), **do not build §9.** Its two
promised free findings — knowledge you cannot act on, a tool with nothing behind
it — are unavailable when you wrote the descriptions yourself against topics you
had just named. An invented roster placed by a derived index always anchors
cleanly, because you made it do that. Say on the page that it is invented, keep
the visual state, and skip the toggle machinery.

### What not to ask

Do not ask about layer stacks, spring constants, frame-rate targets, strand
counts, or how many impulses should be in flight. Those have good defaults in
this document and the person has no way to have an opinion about them. Ask the
four questions, then build.

---

## §1 · The six ideas that make it work

Everything else is implementation. If you only take six things, take these.

### 1.1 A topic is a query, not a folder

**The single most important idea, and it is counter-intuitive.**

People do not file knowledge by topic. They file it by project, by date, by where
it came from, or by nothing at all. A folder called `notes/Fermentation/` can
contain one stray file while the actual fermentation knowledge — forty notes of
it — sits scattered through `cookbook/chapters/`, `clippings/food-science/`, and
four years of `journal/`.

Build the map from folders and you will draw a lie: a huge cluster where someone
happened to dump files, and a speck where they did their deepest thinking.

So: **a topic is a named query.** Its mass is how many notes that query returns
from a full-text index. Run the query, count the hits, that is the body.

```
topic "Fermentation"
  query:  fermentation lactic brine starter culture pH
  hits:   40 notes across 3 unrelated directories
  folder: 1 file
```

The folder count would have drawn a dot. The query draws a lobe.

**Cost:** somebody has to name the topics. That is real, and it is the right
trade. Cluster-detection will hand you hub filenames like `00-INDEX-DRAFT`,
which is not how anyone thinks. Seed the list automatically (§4.2) and let the
human edit it.

### 1.2 Edges are shared notes, not drawn lines

Two topics connect when **the same notes answer both queries**. The weight of the
edge is the size of the overlap.

```
"Fermentation"  ∩  "Nutrition & Fuelling"  →  6 shared notes  →  edge weight 6
```

This produces connections nobody knew about. Our example person had no idea their
gut-microbiome clippings were doing double duty across a cookbook chapter and a
race-nutrition plan; nothing in either folder said so.

Derived edges also mean the map maintains itself. Write a note, re-run the index,
the topology changes.

**One caveat, and it has a mechanical fix.** Full-text matching will happily
link *Marathon Training* and *Bread & Doughs* because both talk about
**hydration**. That is a homonym, not a relationship.

Do not leave this to a human with a pruning tool. Require a hit to carry **at
least three distinct terms** of the topic's query before it counts. A note about
hydration during a long run contains *hydration* and nothing else from the baking
query; a note about dough contains hydration, flour, and crumb. On a corpus with
a deliberately planted homonym this took the false overlap to **zero** with nobody
in the loop.

Keep the shared paths on every edge as well (§4.3) — but as an inspection
affordance and a backstop, not as the primary defence.

### 1.3 Mass follows a fractional power, not a linear count

Size bodies linearly by note count and one huge topic drowns the map. Use a
square root and everything reads flat.

```
topics    r = 7 + 1.05 · n^0.75
projects  r = FLOOR + n^0.7        (FLOOR ≈ 34 — the smallest project outranks a mid topic)
```

`n^0.75` puts a 40-note body at roughly twice a 9-note one, and a 143-note body
about 2.3× the 40 — dominant without erasing its neighbours. Tune the *exponent*,
not the multiplier: the exponent controls ratios, which is what the eye reads.

**Two things about these formulas that have caught every builder so far.**

**`n` is the *floored, uncapped* hit count.** Two different mistakes here, in
opposite directions, and both have shipped:

*Capping before sizing.* §4.3's ~40 cap exists to stop a broad topic connecting
to everything, and it governs **edges only**. Apply it to mass and every topic
larger than the cap comes back at exactly the cap: identical radii, a flat map,
this entire section silently deleted. One builder shipped twenty-nine topics all
sized `n = 34` before noticing.

*Skipping the floor when sizing.* The relevance floor from §1.2 applies
**everywhere — mass and edges alike.** Without it a topic's mass is the number of
notes containing *any one* of its words. One measured build had a topic at 117
raw against 59 floored; another at 98 against 36. Sizing a body by its commonest
word is precisely the lie §1.1 exists to prevent.

The rule in one line: **floored everywhere, capped only for edges.**
`extract.py`'s `hits()` does both and prints a `raw` column beside the floored
one so the difference is visible on every run.

**`r` is a mass radius, not the drawn radius.** The visible lit core is
`r*0.17 + 2.5` and the ink reaches `r*1.85` (§6.3), so `r` is roughly six times
the disc you actually see. Everything keys off this: label anchoring (§1.4 R1),
where a dendrite starts (§7.3), spacing (below). `references/starter.html` uses a
*different, simpler* idiom — a solid disc drawn at `r` with the glow outside it —
because it reads better at small sizes with no label placer. **Pick one and keep
it,** because mixing them makes every core about six times too big.

**Projects are a separate class.** A project is a place work happens; it
outweighs any single subject inside it, and its footprint is a working directory
plus drafts plus notes — none of which a note count sees. Give it its own curve
with a high floor.

**Spacing follows from size, and has one hard rule.** Bodies are spaced on their
*bloom* (`(ra+rb)·1.62 + 34`), not their radius, or the glows sit inside each
other and the labels stack. But soft repulsion competes with springs and a
cooling schedule, so it does not always win: guarantee the invariant separately
with a positional pass after the sim that pushes any pair closer than
`ra + rb + 5` apart by half the penetration each.

**Do not fix a local overlap by raising the global clearance.** That constant is
a *threshold*, not a dial — in the reference build, moving it a few pixels flipped
the whole composition into a different equilibrium. Full numbers, the contact
pass, and the complete spacing table are in `references/layout-and-render.md`.

### 1.4 Weight buys permanence (the label rule)

A map with 34 labels is unreadable; a map with 6 is useless. The resolution is
not a better threshold — it is a **generous** threshold plus a collision rule
that prunes.

Set the always-visible tier deliberately wide, then place labels in tier order,
each trying four sides (below → above → right → left), dropping any that cannot
fit. The map letters as much as it can hold rather than as much as an arbitrary
number allowed. Full rules in §6.4.

### 1.5 Depth is capped at three

L0 the whole brain · L1 one body opened, its links fanned into a ring around it ·
L2 that ring's leaves. **Never a fourth level.** Beyond three you have built a
file browser with extra steps, and the reader has lost the thread back to the
whole.

### 1.6 Two colours, two populations

The map holds two kinds of thing, and colour is how a reader separates them
before reading a single label:

- **The primary hue is the library** — markdown notes, folders, files, projects.
  Things the person *wrote*. Roughly 90% of what is drawn.
- **The secondary hue is capability** — skills, tools, saved memory. Things that
  *act on* what they wrote. Roughly 10%.

In the running example: *Fermentation*, *Marathon Training*, *Chapter Drafts* and
the novel's project folder are all the primary hue. A `recipe-scaler` tool, a
`pace-calculator`, and a saved note that this person always wants dialogue
critiqued before prose — those are the secondary hue, wired into whichever
subjects they touch.

Two rules make it work, and the second is the one everyone misses.

**Colour all four surfaces, not just the dot.** The body, the wires leaving it,
the unformed growth around it, and any impulse travelling on it. A secondary-hue
node sitting on primary-hue wires is a primary map with coloured dots in it.

**The secondary hue must be rare in motion.** Capability was ~36% of the bodies
in the reference build; distributing ambient activity evenly made a third of
every spark the accent colour, and it stopped reading as *a different kind of
thing*. Hold it to about **one animation in twenty** and each one lands as an
event. Pause on a random frame — if more than one or two moving elements are the
accent hue, it is too much.

The palette is fourteen tokens and the split is explicit in the contract; five
worked palettes in `references/theming.md`.

---

## §2 · What you need before you start

### Required

- **A markdown library.** Anything from a few dozen files up. Obsidian vault,
  Logseq graph, a folder of notes, a docs tree. It does not need links or tags —
  this design deliberately does not depend on them.
- **A full-text index over it.** SQLite FTS5 with BM25 is ideal and free.
  `ripgrep` with scoring works. Any search returning ranked paths for a query
  string is enough. Vector search is *not* required and arguably worse here: you
  want deterministic retrieval, so the map tells the truth about what is
  findable.
- **A browser with WebGL2.** Every browser shipped since 2017 has it. The
  reference build is WebGL + canvas + SVG + vanilla JS, no framework and no
  bundler; `references/starter.html` is one file you can open from disk.

### Optional but valuable

- **Project roots** — the working directories where output actually happens.
  These become the heaviest bodies.
- **Assistant memory files** — if a tool keeps per-project memory, those become a
  third class of node and make the map an honest picture of what it can recall.
- **A design token sheet** — if the surrounding application has one, derive the
  palette from it rather than inventing a parallel one (§10).

### Explicitly not needed

- Wikilinks or backlinks. Nice if present, but folder-and-link graphs are exactly
  what this design replaces.
- Embeddings, a vector store, or a graph database.
- A server. The whole thing can be a static page fed by a JSON dump.

---

## §3 · Build order

Seven phases. Each leaves you with something that runs. Do not skip ahead —
the later phases are tuning, and tuning a wrong data model is wasted work.

**Phase 0 — Run the starter.** Open `references/starter.html`. It is a working
living brain with fake data and no build step, and it proves the parts that are
hardest to get right from prose: the four layers, the camera agreeing across all
of them, the WebGL weft, and the pointer state machine. Read it before you write
anything. *(§0, §6)*

It is **not** the finished article, and the gap is roughly half of §6.4 and §7.
Missing: the tier system and the four-side label placer (§1.4, §6.4 — the
starter's labels are unconditional), impulse hops and continuation (§7.1), the
wash under a travelling impulse (§7.1), discharge arcs entirely (§7.2), the heat
map and the two-state burst timer (§7.4 — the starter's timer is a flat interval,
which is exactly the metronome §7.4 tells you not to build), rim weighting (§7.4),
the accent-rarity rule (§1.6), first-ring lighting on drag (§8.3), and edge
inspection (§4.3). Treat it as a proven skeleton, not a template to fill in.

**Phase 0b — Wire up the pipeline.** Copy `extract.py`, point `VAULT` at their
library, fill in `EXCLUDE`, and run `--seed`. You now have a proposed topic list
from their own corpus and a working index, before writing anything. Copy
`verify.mjs` alongside it so you can measure from the first render rather than
at the end. *(§4, §12)*

**Phase 1 — Inventory.** Count what exists. Notes per directory, project sizes,
memory files. Write the numbers down; you will use them for mass and you will be
surprised by them. *(§4.1)*

**Phase 2 — Topics.** Write 15–35 named topic queries. Run each against the
index, record hit counts. **Then test the list for duplicates before you compute a
single edge** (§4.3) — the most common failure at this phase is thirty labels over
twelve real subjects, and it does not look like a failure. 15–35 is the range a
library *might* support, not a target to hit: a 350-note vault honestly holds
about twelve. Compute pairwise overlaps, dump to JSON, and **look at the numbers
before drawing anything** — if a topic you know is large comes back small, your
query is wrong, not the data. *(§4.2, §4.3)*

**Phase 3 — Static layout.** Force pass, then normalise to the frame. Circles and
labels only, no animation. Get the composition right here; it is far cheaper to
fix now. *(§5)*

**Phase 4 — Tissue.** Curved multi-strand edges, per-node arbor, unformed growth
sprouts. Still static — but build it on the GPU from the start (§6.1). Retrofitting
that later means writing the layer twice. *(§6.2, §7.3, `references/webgl-weft.md`)*

**Phase 5 — Life.** Impulses travelling the wires, arcs between neighbours,
signals firing into the unformed. *(§7)*

**Phase 6 — Interaction.** Wheel zoom, pan, elastic drag, double-click depth.
*(§8)*

**Phase 7 — Capability layer.** Skills and tools as their own node class, with
on/off toggles and measurement. *(§9)*

---

## §4 · The data model

### 4.1 Node classes

Four classes, deliberately few. Each is visually distinct and means something
different.

| class | what it is | mass from | reference colour |
|---|---|---|---|
| `project` | a place work happens | files + drafts + memory, floored | brightest core |
| `topic` | a named query over the library | hits returned by the index | mid core |
| `capability` | a skill, tool, or assistant ability | `11 + 0.09 · n` over its evidence | accent |
| `memory` | what an assistant remembers per project | file count | dim |

Optionally an `archive` class — a large clippings or deep-reading folder that
behaves like a project because it is on its way to becoming one.

**Schema:**

```jsonc
{
  "id": "fermentation",
  "label": "Fermentation",
  "class": "topic",
  "n": 40,                       // hits, files, whatever the class counts
  "sub": "40 notes",             // the second line under the label
  "query": "fermentation lactic brine starter culture pH",
  "paths": ["clippings/food-science/…", "…"],   // top hits, for L2
  "tier": 1,                     // label permanence — see §6.4
  "pole": [0.19, 0.46]           // optional: pinned anchor, 0..1 of the frame
}
```

**Edges:**

```jsonc
{ "a": "fermentation", "b": "fuelling", "w": 6,
  "shared": ["clippings/food-science/microbiome-2023.md", "…"] }
```

### 4.2 Seeding the topic list

Do not ask someone to invent 30 topics from a blank page. Generate candidates,
then have them edit:

1. **Directory names**, cleaned up — `MARATHON_LOGS` → "Marathon Training". Good
   for structure, bad for coverage.
2. **Cluster hubs** — community detection over whatever link graph exists, take
   the highest-degree note per community. Finds structure nobody named.
3. **Frequent capitalised n-grams** across the corpus, stop-worded. Catches
   vocabulary the folders miss.
4. **The person's own index documents** — a README, a project outline, a
   manifesto. These name what they care about *in their own words*, which is
   exactly what a label should be.

Merge, dedupe, present as an editable list with a suggested query per topic.
Expect half to be rewritten. That is the point.

### 4.3 Computing edges

```
for each pair (A, B) of topics:
    w = |hits(A) ∩ hits(B)|
    if w >= MIN_OVERLAP:  emit edge (A, B, w)
```

`MIN_OVERLAP` around 2 for a small library, 3–4 for a large one.

**The cap applies here and nowhere else.** Cap hits per topic at around 40 when
computing overlaps, so a broad topic does not connect to everything. **Mass is the
uncapped count** (§1.3). Getting this backwards flattens the map.

**Require several distinct query terms per hit** — three is a good floor — before
a note counts toward an overlap. This is the homonym defence from §1.2 and it is
one line.

### The duplicate test — run this before you draw

Average degree is a weak instrument and it will not save you. **Both independent
builds of this map wrote roughly thirty topics, and both had families of near-
identical ones — Jaccard 0.75 to 1.00 on their full hit sets, in one case three
labels returning the byte-identical 63 notes — while average degree sat at a
perfectly healthy 4.3 and 5.0.** A family of three synonyms forms a beautifully
degreed clique. The check passes and the map is a lie.

So measure it directly:

```python
J = len(hits(A) & hits(B)) / len(hits(A) | hits(B))    # uncapped sets
```

| J | what it means | what to do |
|---|---|---|
| **≥ 0.80** | one subject wearing two labels | merge them |
| 0.5 – 0.8 | genuinely overlapping subjects | keep both, expect a heavy edge |
| < 0.5 | distinct | fine |

Do this before edges, and re-run it after any query edit.

**Then** the degree check: if every topic connects to every other, your queries
are too broad or the cap is too high; if nothing connects, they are too narrow.
Aim for an average degree of 4–8. It is a backstop, not a filter.

**Keep the shared paths on the edge.** They make an edge inspectable — click it
and show *why* two topics are connected. This is also how a human prunes the
homonym links from §1.2.

Full extraction code in `references/data-model.md`.

### 4.4 Poles — giving the map an axis

If the library covers two genuinely different kinds of work — craft and creative
writing, say, or client delivery and personal research — pin one body from each
at opposite anchors and let the force pass arrange everything between them.

```js
{ id: 'kitchen', pole: [0.19, 0.46] }     // the practical pole
{ id: 'novel',   pole: [0.81, 0.54] }     // the creative pole
```

This does more than look good. It makes the map *legible as a statement about the
person*: here is the axis your work runs along, and here is what sits between the
poles bridging them. In the running example, a topic like *Food Writing* lands in
the middle and turns out to be the hinge between the two halves of the library.

---

## §5 · Layout

A force pass for **shape**, then a normalisation pass for **extent**. Keeping
those separate is the single biggest layout lesson — trying to make one set of
constants do both produces a tight ball in an empty sky.

Full annotated implementation and a tuning table in
`references/layout-and-render.md`. The four constants that matter:

**Repulsion uses `pow(r, 1.4)`, not `r²`.** With `r²`, a large body repels
everything so hard it is expelled to the rim of the graph it created. Your
biggest, most important node ends up in a corner.

**Centring is by degree, not by mass.** A hub belongs in the middle because
*everything reaches it*, not because it is heavy. This one line is what stops
projects being flung outward — it is the fix for the most common ugly
force-layout result.

**A soft disc wall.** A force layout has no opinion about shape; without a
boundary it settles into whatever diagonal smear the edges imply.

**Normalisation sets extent, and never scales radii.** Spreading positions
without growing discs is precisely what unstacks labels. Padding must clear the
*labels* (~30px below a body), not just the radius.

**If it feels crowded**, do not shrink the nodes and do not zoom out.
Normalisation refits to the frame, so absolute size is fixed — what buys
breathing room is the *ratio* of spacing to body size. Increase repulsion and
spring rest lengths together.

---

## §6 · The render stack

### 6.1 Four layers, back to front

| # | element | contents | drawn with | why here |
|---|---|---|---|---|
| 1 | canvas | **wires and dendrites** | **WebGL2** | the wiring, and the bulk of the geometry |
| 2 | canvas | bodies, membranes, cores, halos | Canvas2D | over their own wiring |
| 3 | canvas | **impulses, sparks, heat** | Canvas2D | over the bodies, so an arriving signal is visible |
| 4 | svg | labels, focus rings, hit targets | SVG | **the reading layer**, and the only one the pointer touches |

One camera drives all four. The SVG layer gets a `transform` on a wrapping
`<g id="cam">`; the Canvas2D layers get the same matrix through `setTransform`;
the WebGL layer reproduces it in its vertex shader. Miss one and that layer
slides over a static map. Layers 1–3 are `pointer-events: none`.

**Why the wires are on the GPU.** They are the majority of the geometry —
thousands of curve segments — and Canvas2D must rebuild every one of them every
frame, because a `Path2D` has nowhere to keep geometry between frames. Measured,
that is **18.6ms of JavaScript per frame while dragging a body**, which caps the
map at 54fps on any machine that will ever be built. On the GPU the same layer
costs **0.03ms**: the geometry goes up once, each vertex carries the index of the
body it belongs to, and the vertex shader displaces it from a small uniform array.
A frame becomes two uniform uploads and two draw calls, and dragging rebuilds
nothing.

Full derivation, shader code and the four things that will bite you are in
`references/webgl-weft.md`; a working implementation is in
`references/starter.html`.

**Why the bodies are not.** They are few and intricate, and they measure at the
noise floor of a layer-by-layer sweep. Reproducing a membrane, its cytoskeleton
and its nucleus in shaders is a great deal of work for nothing. Only move a layer
to the GPU to escape *CPU* cost from rebuilding geometry — never to reduce fill,
which is the same pixels through a different door.

**Why the labels are SVG.** Text layout, focus rings and hit-testing are free
there and painful everywhere else. Keeping the only interactive layer in the DOM
also means the pointer logic never has to hit-test a canvas.

**If WebGL2 is unavailable,** fall back to Canvas2D for layer 1 and accept the
frame rate. Do not build a hybrid that uses some of each — two paths that are
meant to agree will drift, and the difference always surfaces as something
maddeningly subtle.

### 6.1b One curve function, used by both layers

The architecture *forces* a wire to be evaluated twice: the wire itself in the
vertex shader, and the impulse riding it in JavaScript on the traffic canvas. **If
the two disagree, every signal runs beside its wire instead of along it** — up to
20px of daylight at mid-span on a long edge, which does not read as a bug. It
reads as a slightly loose, slightly cheap-looking graph, and you will stare at it
for a long time.

So fix the curve once and make both layers use the same formulation. This document
has historically shown a **cubic** with controls at 0.3/0.7 in the layout
reference and a **quadratic** with one mid-span control in the WebGL reference;
for the same `bow` the cubic bows about **1.5× further**. They are not
interchangeable. Pick the quadratic — it is cheaper in the shader and one control
point is easier to keep in sync — and write the JavaScript to match:

```js
/* Must equal the shader's curve() ARGUMENT FOR ARGUMENT, including the strand
   offset. A JS version that returns the bundle centre line while the shader
   spreads strands puts every impulse up to 3.4px off the strand it is meant to
   be riding — small, and exactly the invisible-as-a-bug drift this section is
   about. s = strand index, n = strand count. */
const curve = (A, B, bow, s, n, t) => {
  const dx = B[0]-A[0], dy = B[1]-A[1], L = Math.max(Math.hypot(dx,dy), 1);
  const nx = -dy/L, ny = dx/L, m = 1-t;
  const cx = A[0]+dx*0.5 + nx*bow, cy = A[1]+dy*0.5 + ny*bow;
  const px = m*m*A[0] + 2*m*t*cx + t*t*B[0];
  const py = m*m*A[1] + 2*m*t*cy + t*t*B[1];
  const env = Math.pow(Math.max(Math.sin(Math.PI*t), 0), 0.7);
  const off = env * (s - (n-1)*0.5) * 3.4;
  return [px + nx*off, py + ny*off];
};
```

Same for `bow` itself: one formula, used by the geometry builder and the traffic
layer alike. **Verify it rather than trusting it** — walk the traffic layer's own
curve at a few values of `t` and assert the weft framebuffer has ink within a few
device pixels of each point. One builder shipped the mismatch and only found it
while writing up the work.

### 6.2 Edges are bundles, not lines

A single line reads as a diagram. A connection should be **two or three curved
strands that diverge and reconverge**, count by weight:

```js
strands = w >= 6 ? 3 : w >= 3 ? 2 : 1
```

Tag every strand with its endpoints so it can be rebuilt live when a body moves:

```html
<path class="strand s1" data-a="fermentation" data-b="fuelling" data-bow="34.2" d="…"/>
```

**Do not hang decoration off an edge.** Tendrils attached to an edge visibly
detach when either endpoint moves. All decoration belongs *inside a node group*
so it travels with the body.

### 6.3 Node bodies

**These are drawn on the Canvas2D tissue layer (§6.1, layer 2), not in SVG.** The
markup below is shown as SVG because it is the clearest way to express the
nesting and the ordering; port it to canvas draw calls. Only labels, focus rings
and hit targets live in the DOM. Build each body **at the origin and `translate()`
into place** so the paths and gradients cache per radius (§11.4).

```html
<g class="nd tier1" data-id="fermentation" tabindex="0">
  <g class="dec">…arbor + unformed growth…</g>   <!-- moves with the node -->
  <circle r="{r*1.85}" fill="url(#glow)"/>        <!-- the bloom -->
  <circle r="{r*0.17 + 2.5}" fill="{coreColour}"/><!-- the lit core -->
  <circle class="hit" r="{max(26, r*0.9)}"/>      <!-- transparent, pointer target -->
  <text …>label</text>
</g>
```

**Brightness rides mass.** Largest bodies get a near-white core, mid bodies the
bright accent, small ones the base tone. Three steps, no gradient — it reads as a
hierarchy rather than a ramp.

### 6.4 Label rules — the full set

**R1 · Anchor to the core, not the halo.**
`y = centre + max(14, r * 0.34) + 11`. Anchoring on the full radius throws a
large body's name 90px into empty space; the visible core is only `r*0.17`, so
the label must key off *that*.

**R2 · Weight buys permanence.**
- Tier 0 — projects and poles — always lettered, largest type.
- Tier 1 — topics above a **generous** threshold (7+ notes) — always lettered,
  one step down.
- Tier 2 — everything smaller, plus every capability and memory node —
  **silent until hovered or until its level is opened.**

Set tier 1 generously on purpose. R3 decides what actually fits.

**R3 · Rank wins collisions, and the loser is dropped — never shrunk.**
Place in tier order. Each label tries four sides: below → above → right → left.
Take the first that does not overlap an already-placed box. If all four are
blocked, render nothing. A half-size label is worse than no label.

**R4 · Text is the top reading layer.** Nothing paints over a glyph.

**R5 · Depth gates detail.** L0 / L1 / L2. Never a fourth.

**R6 · Labels do not scale with the camera.** If you zoom by scaling the whole
layer, glyphs balloon. Either counter-scale text by `1/z`, or — better — make
"opening" a *re-layout* rather than a magnification, which sidesteps the problem
entirely (§8.4).

---

## §7 · Neurons

This is where the map stops being a diagram. Full implementation in
`references/neurons-and-interaction.md`.

### 7.1 The impulse — a travelling run, not a flash

The instinct is to light a whole wavefront: every edge at hop-distance *k* from a
source, together. **Do not.** That is a flash — a whole shell of the graph going
bright at once — and it reads as a strobe. Measured, it also put fourteen times
more light on screen than the travelling version.

A nerve impulse is a **short bright run travelling one wire**, arriving at a
node, then either dying or picking *one* next wire and carrying on.

| parameter | value | why |
|---|---|---|
| concurrent | ≤ 16 | sparse enough to follow one with your eye |
| speed | `rand(0.16, 1.55)` | a tenfold spread — some crawl, some dart |
| trail | 0.34 of the edge, 16 samples | a comet, not a dash; alpha falls as `(1-k/N)^1.7` |
| continuation | `0.74 − hops × 0.07` | a falling chance, so it peters out after 3–4 hops |
| spawn | every 0.24–1.05 s | traffic without clutter |

**The wire lights under the impulse.** Wash the whole strand in the signal's
colour at `sin(π·t) · 0.34` — brightest mid-traverse, fading at both ends. You
see which connection is carrying just before the head arrives and just after it
has gone. One extra stroke per live signal.

**Colour the impulse from your own palette, not white.** White reads as a spark
sitting on a wire; the base family reads as the map's own substance moving
through itself.

### 7.2 Sparks — crackle between adjacent wires

A firing neuron does not light one clean path; the field around it discharges
into whatever is near.

While an impulse travels, occasionally (`p ≈ dt × 2.2`) throw a **short jagged
arc** to a random point on a wire sharing one of its endpoints. Three jittered
midpoints, life ~0.15s, capped at ~14 concurrent. Reject if the target is closer
than 14px (invisible) or further than 150px (reads as a stray line).

This is the one place a hard near-white core is right — it is a discharge, not
tissue.

### 7.3 Unformed growth — the brain reaching

**The most distinctive element, and the easiest to get wrong.**

Every body fires rays around the clock and keeps the directions **more than ~24°
from any real edge**. Those get a short branching sprout — the beginnings of a
connection that does not exist yet.

**Grow them as smooth arcs, not forks.** A tree of straight branches reads as a
shrub. Walk each order in three steps with a *constant curl* per branch (so it
bends consistently rather than zigzagging) plus a wobble that grows with depth,
emitted as chained `Q`/`T` so there is no corner anywhere.

**Three failure modes, all of which happened:**

1. **Too long.** Tripling the reach turns them into dandelions that dominate the
   map. **Keep the whole arbor to roughly one node radius `r` end to end** — so
   a first-order trunk of about `0.4r`, and the recursion provides the interest,
   not the length. (`r` here is the mass radius of §1.3, ~6× the visible core.)
2. **Too uniform.** Forty evenly-spaced rays of equal length is a starburst —
   uniform and noisy at once. Recursion with graded lengths fixes this; more
   randomness does not.
3. **Floating, or swallowed — the same mistake in two directions.** Start the
   stub at the **visible core radius**, not at `0.9 × the full radius`: on a large
   body those are 60px apart and the sprout hangs in the bloom attached to
   nothing. But the reciprocal is just as common and harder to diagnose: a body's
   bloom reaches `r*1.85` while its arbor only reaches about `r`, so **the
   dendrites vanish on exactly the bodies that have the most of them.**

   Two causes, and the second is the one that wastes an afternoon. Usually it is
   the bloom's gradient — give it a faster falloff and an extra stop around 0.55.
   But if the arbor is invisible on *small* bodies too, the bloom is innocent and
   the alpha is the problem: `unformed growth .16` is an alpha against
   `--wire-dim`, and that value was calibrated for a bright blue. Derive it from
   the actual colour instead (`palette.js` does), or a dark `--wire-dim` renders
   the whole arbor at near-black. Check a large body **and** a small one before
   touching either.

**The generator.** `references/starter.html` builds the arbor and is the working
reference for the geometry. It keeps only the tip positions; §7.4's spark system
also needs **`runs`** — the root-to-tip chains, as arrays of segment indices — so
a signal can traverse a sprout rather than teleport to its end. Record them as you
build each branch; reconstructing them afterwards is far more work.

**Signals fire out along them.** Roughly a quarter of arrivals take a sprout
instead of an edge: the impulse runs the trunk and **flares as it reaches a tip
with nothing on the other side**. This is the thesis of the visual made
literal — firing into directions nothing has connected to yet.

### 7.4 Tip sparks — where the map is still thinking

Impulses on the wires say *these two subjects are related*. Sparks on the
**unformed stubs** say something better: *this is where the thinking is still
happening.* This is the element that most changes how the map reads, and it has
four properties that all have to be right at once.

**Sparks, not journeys.** A charge into a stub is a jolt. Put the speed floor
high enough that nothing crawls (`rand(7,22)`, with a ~1-in-5 chance of a further
1.8–3.2× kick), and scale the trail length to the speed or the fast ones smear
and the slow ones vanish.

**Bursts, not a metronome.** A spark every ~41ms forever reads as a *loop*
however random each pick is — the eye locks onto the rate, not the positions. Run
a two-state timer: a readable pause (0.1–0.5s), then a rattle of several sparks
mostly on *one* body. The reference build lands at ~10 sparks/sec in bursts of
~6, down from ~24/sec flat: **less total activity, and far more alive.**

**The edge thinks hardest.** Weight the pick by distance from the centre of mass
(`w = 1 + 26·d³`, pooled once as a flat array). That puts 73% of sparks on the
outer half of the graph — about 5× per body — because growth happens where the
network is still open, and the crowded middle is settled.

**The secondary class barely sparks at all** (§1.6). Pull it out of the weighted
pool and give it one rare draw at 5%.

**Tips are lit by traffic, never by default.** Keep one decaying heat map of
"what was just fired at" and draw only those bright; everything else sits at a
low breathing hum. A signal reaching the end of a chain dumps an over-unity flare
(1.85) and usually kicks a sibling stub — that kick is what makes a lit tip read
as thinking rather than as a single arrow arriving.

Full code, the weighting table, and the offline timer replay are in
`references/neurons-and-interaction.md` §3b.

### 7.5 Do not animate hundreds of SVG paths

Giving every growth stub its own CSS opacity keyframe — 334 of them at varying
phases — is a repaint storm. SVG geometry does not get its own compositor layer,
so each dirties the tree on its own schedule.

**Make the sprouts static and let the signals be the only motion.** It performs
an order of magnitude better and the motion means something.

---

### 7.5 The accent-rarity rule applies to every kind of motion

§1.6 sets the contract: the secondary population is rare in *lit* elements, on the
order of one animation in twenty. §7.4 states the rule for tip sparks. **It is
needed in two more places, and the second one is where the leak actually
happens.**

**Apply the rule to the WIRE, not the body.** This is the correction that
matters, and getting it half-right is worse than not knowing: one build drew its
launches from the library population exactly as told, and still measured **45% of
lit traffic on the accent hue.** Having chosen a library body it then picked one
of that body's out-edges uniformly — and a quarter of all edges touch a
capability. The body was innocent; the edge was the leak.

So, three places:

1. **The launch edge.** Choose the *wire*, weighted so accent wires are drawn
   about one time in twenty. Choosing a library body first does not help, because
   library bodies have accent edges.
2. **The continuation hop.** An impulse picking its next wire uniformly walks
   into the accent population for free. Same weighting at the hop.
3. **Arrival at a capability.** Every out-edge is now accent, so *any* non-null
   continuation hands the accent population a free hop. Let the signal die
   there — a capability is a leaf in the story the map is telling.

### Measuring it: three tests, because one cannot work

The document used to imply a single check, and the three plausible ones disagree
on a correct build — one build measured **73.7% on a single frame and 5.5% over
two minutes**, and both numbers were right about different quantities. Split them
and say which is which:

| test | window | catches | verdict |
|---|---|---|---|
| **ceiling** | 20–30s | a leak — loud, 22–45%, obvious fast | fail above ~15% |
| **wiring** | instant | the feature deleted: assert the accent pool is non-empty and reachable | fail on empty |
| **floor (soak)** | 2+ minutes | over-correction to zero | fail below ~2% |

The ceiling test is valid short *because a leak is loud*. The floor test is not:
see the branching warning below. And **do not use the frame heuristic** — "pause
on a frame, count the accent elements" cannot coexist with §7.4's burst design,
which puts ~6 sparks on one body by construction, so one burst in twenty is a
coral firework and a single frame proves nothing either way.

**The rule has a floor as well as a ceiling.** The first correction usually
overshoots to zero accent animations, which is not "rare", it is off. One build
went 73.7% → 0.0% in a single edit. Land it by measurement, not by argument.

**Sprout traversal is a branching process, so a short window measures noise.** If
a signal reaching a tip kicks a sibling with probability 0.78, one seeded stub
yields about 4.5 animations and one accent *decision* yields about nine accent
animations. At a realistic burst rate a 15-second sample contains **less than one
accent decision on average** — so a pixel-sampling check can read "0 of 74" on a
correct build and pass a build with the feature deleted. Instrument the app to
count independent decisions separately from their descendants, and sample for
minutes, not seconds.

---

## §8 · Interaction

Full implementation in `references/neurons-and-interaction.md`.

### 8.1 The pointer state machine

```
pointerdown on a body   → arm 'node', record which, DO NOT capture
pointerdown on the void → arm 'pan',  record origin, DO NOT capture
pointermove > 4px       → NOW capture; begin dragging or panning
pointerup               → release everything, release capture if taken
```

**Deferring capture is a correctness fix, not an optimisation.**
`setPointerCapture` retargets every subsequent event to the capturing element, so
the browser's own `click` and `dblclick` fire with `target = container` and never
reach the node. Capture exists so a *drag* keeps tracking when the cursor leaves
the element — and nothing is being dragged until something has moved.

### 8.2 Wheel zoom, about the cursor

Keep the world point under the pointer fixed:

```js
const world = [(px - cam.tx) / cam.z, (py - cam.ty) / cam.z];
const z2 = clamp(cam.z * Math.pow(0.9988, e.deltaY), 0.42, 3.4);
cam.tx = px - world[0] * z2;
cam.ty = py - world[1] * z2;
```

That is what makes a zoom feel like leaning in rather than the map jumping.
Multiplicative per notch so in and out are symmetric. Register with
`{ passive: false }` or `preventDefault` is ignored.

### 8.3 Elastic drag — the web has tension

Every strand is a spring at its resting length. The body under the cursor is
**pinned**; everything attached is pulled, resists, and eases back over a
minute. Past `MAXPULL ≈ 300px` the web resists rather than stretching further.

**Light the first ring while held.** Index adjacency once (`node → strands`)
rather than scanning every strand each frame. It costs one extra pass over the
dozen edges you are touching and makes the map feel like it is answering your
hand.

### 8.4 Depth — opening a body

**Open on double-click.** Single click is indistinguishable from the start of a
drag; any movement threshold picks a side and feels broken on the other. Support
both the native `dblclick` (which works once capture is deferred) *and* a manual
double-press with a 500ms window, which also covers touch.

**The two paths will cancel each other unless you latch.** Both fire for one
user gesture. If each calls a toggle, the manual path opens the body on the second
`pointerdown` and the native `dblclick` arrives a few milliseconds later and shuts
it again — so depth appears not to exist at all, with no error anywhere. Keep the
id and a timestamp of the last open and ignore a second request for the same id
inside ~400ms:

```js
if (id === lastOpen.id && now - lastOpen.t < 400) return;   /* the other path won */
lastOpen = { id, t: now };
```

One more, if you are working from `starter.html`: it calls `preventDefault()` in
`pointerdown`, which suppresses the compatibility events `click` and `dblclick`
are derived from, so the native path never fires there at all. `user-select: none`
and `touch-action: none` already do that job; drop the `preventDefault`.

**L1 is a re-layout, not a magnification.** The opened body takes the centre; its
links **leave their places in the graph and fan into a ring around it**;
everything else is pushed out past the rim and dropped to ~16% opacity. Its edges
are rebuilt every frame from the animated positions so the fan actually moves.

Zoom only slightly (1.2–1.3) and let the *layout* do the work. This keeps labels
at their designed size — the counter-scaling problem in R6 never arises.

**Size the ring from the viewport at the moment you open, not in world units.**
A fixed `RX = min(430, W*0.39)` is computed against the world, then drawn at 1.3×
zoom into a viewport whose aspect is not the world's — and if you built the edge
inspector §4.3 asks for, with a panel eating 350px of width. The result is ring
members off the right edge and under the panel. §12's check 7 asks you to assert
the ring is on screen, and a world-unit ring cannot promise it. Derive `RX`/`RY`
from the visible rectangle *after* choosing the zoom, and leave room for any
panel that will be open.

**While a body is open, the springs must yield.** The ring is the authority
there. If `relax()` runs unconditionally it will haul the ring back in as fast as
the fan pushes it out.

**Closing:** single click on the void, or Escape.

---

### 8.5 What the camera fits at startup

Never discussed, and the obvious choice is wrong. §5 normalises the layout into a
known content box inside the world — `[padX, W-padX] × [padY, H-padY]`. Fitting
the **nominal world** is the natural thing to write and it wastes the padding
twice over: measured on a 1.45:1 world in a 1.75:1 window, **514px of slack on a
1578px viewport.** Fit the **content box** — the actual bounding box of the bodies
plus their blooms plus a small margin — and you get it all back.

```js
const b = bodyBounds(nodes, /* include blooms */ true);
const z = Math.min(vw / (b.w + M*2), vh / (b.h + M*2));
```

Recompute on resize. Two lines, and it is the difference between a map that fills
the frame and one that sits in a pool of black.

---

## §9 · Capability toggles (skills on/off)

*Planned functionality. The map is the right surface for it; the design is in
`references/performance-and-capability.md`.*

### 9.1 Why put capabilities on a knowledge map

Because it answers a question nothing else does: **where is there knowledge but
no capability, and capability with nothing behind it?**

Place each capability by running **its own description through the same index**
the topics use. It lands where the library says it belongs — derived, not
hand-wired. Two readings then fall out for free:

- A topic with mass and **no capability attached** — knowledge you cannot act on.
  In the running example, a 17-note body on *Sourdough Troubleshooting* with no
  tool that knows it exists.
- A capability with **no topic** — it drifts in an *unanchored* gutter. Loaded
  every session, paid for in tokens every session, backed by nothing. Our example
  person carried a suite of video-editing tools and had never written a note
  about video.

### 9.2 The toggle mechanism

Most assistant runtimes have no per-skill switch — enable/disable is per-plugin
or per-bundle. So the map implements it, and the honest mechanism is **renaming
the skill's entry file aside**:

```
<skills-root>/<name>/SKILL.md   →   <skills-root>/<name>/SKILL.md.off
```

Fully reversible, nothing lost, and the runtime simply stops seeing it.

**This writes into user configuration, so it needs discipline:**

1. **An explicit root allowlist.** Nothing outside declared skill directories.
   Resolve to an absolute path and verify containment *after* resolution.
2. **An append-only receipt log** — `{when, skill, from, to, actor}`.
3. **One-click restore-all**, driven by the log rather than by guessing.
4. **Rename only. Never delete, never edit contents.**
5. **Refuse on ambiguity.** If the path does not match the expected shape
   exactly, do nothing and say why.

### 9.3 Visual state

- **On** — filled accent body; wire to its topics carries current.
- **Off** — hollow ring; wire present but dark and dashed.

Keeping the dark wire matters: you can see the *shape* of what was switched off,
which makes it an experiment rather than a deletion.

### 9.4 Measuring the effect — be honest

Toggling is easy. Proving it helped is not.

**Measurable automatically:** tokens per session, tool calls per task, time to
first output, context bytes at startup.

**Not measurable automatically:** whether the result was better.

Build a **lab notebook**, not a benchmark: record the toggle state, stamp the
sessions that ran under it, surface the cheap metrics beside a field for the
person's own judgement. Anything claiming to score quality automatically is
lying. The metrics tell you what it *cost*; only the person can say what it was
*worth*.

---

## §10 · Theming

Everything draws from fourteen tokens. Swap the values, keep the names, and the
whole thing re-themes without touching drawing code. Five complete palettes —
Cobalt, Amber CRT, Bioluminescent, Ink, Solar — plus the full contract and the
accessibility notes are in `references/theming.md`.

**Two rules hold across every palette:**

1. **The accent is a different *family*, not a different shade.** If capabilities
   are a lighter version of the wire hue they read as "more important wires".
   They must read as a different kind of thing.
2. **The signal is made of the base hue, not white.** White reads as a spark
   sitting on a wire; the base family reads as the map's own substance moving
   through itself. Reserve near-white for discharge arcs.

**A light theme is a real port, not a token swap** — additive blending on a pale
ground produces white and the map disappears. See `references/theming.md` §3.

**If the map lives inside an application that already has tokens, read them at
runtime** rather than hand-copying values. A hand-written copy is a second source
of truth and it will drift.

Other axes worth exposing: motion (`full` / `calm` / `still`, with `still`
automatic under `prefers-reduced-motion`), label density, signal rate, growth
length, and glow weight.

---

## §11 · Performance budget

A living brain is a full-screen animation that never stops. It will sit in a
background tab beside everything else the person is doing, so the target is not
"smooth enough" — it is **cheap**.

### 11.1 The two currencies

Every frame spends from two accounts that behave nothing alike.

**JavaScript / CPU.** Building geometry, stepping physics, recording draw calls.
Resolution-independent — the same cost at 1080p and at 4K — and roughly the same
on every machine within a factor of two or three.

**Rasterisation / GPU.** Actually filling pixels. Scales with *area*, so it
quadruples when the display does, and it varies enormously between machines. A
software rasteriser — headless Chrome, a VM, an old integrated part — is 10–30×
slower and **inverts the usual tradeoffs**: blits become expensive, draw calls
become cheap.

Diagnose which one you are spending before optimising anything. Chrome's tracing
gives you both: `disabled-by-default-devtools.timeline` for main-thread JS, `viz`
and `gpu` for raster.

The reference build's turning point was a single number. At 33ms per frame the
split was **18.6ms JS / 14.7ms raster** — the JavaScript alone capped it at 54fps,
and no amount of GPU headroom would have moved it. That is what sent the wires to
the GPU (§6.1). The frame went to 8.4ms.

### 11.2 One machine's numbers, as a reference point

**These are not thresholds and this table is not a gate.** They were measured on
one fast desktop, at 120Hz, on a 59-body map. Quote them to yourself as "this is
what healthy looked like there", never as "this is what mine must do".

| section | at rest | dragging a body |
|---|---|---|
| bodies (Canvas2D) | 0.54ms | 0.54ms |
| traffic (Canvas2D) | 0.36ms | 0.36ms |
| physics | 0.14ms | 0.31ms |
| wires + dendrites (WebGL) | 0.03ms | 0.03ms |
| **total JS** | **1.57ms** | **2.53ms** |

**The frame budget is one frame at whatever the display actually runs at.** 60Hz
is the common case and 16.7ms is a lot of room; 120Hz is a nice-to-have, not a
target, and chasing it on hardware that cannot reach it produces a worse map than
running comfortably at 60. Read `screen.refreshRate` if you like, or just measure
what you are getting and aim to hold it steady — **a stable 60 beats a jittery
90 every time.**

**Only the JS number is portable.** It is resolution-independent and roughly
constant across machines. Frame rate depends on the display, the pixel count,
whether there is a real GPU, and what else is open. A build measuring 0.4ms of JS
on a laptop that renders at 30fps under a software rasteriser is *correct* — one
builder measured exactly that and had to be told not to go looking for a bug.
Report JS; treat frame rate as a property of the machine.

### 11.3 Quality tiers — the map should fit the machine

**Build the ladder, and let the person move on it.** A living brain is a
full-screen animation that never stops; on an integrated laptop GPU at 4K it will
not do what it does on a workstation, and the answer is to draw less rather than
to run badly. Every lever below is a few lines, and they are listed in order of
how much they buy.

| lever | what it does | cost bought |
|---|---|---|
| **1 · device pixel ratio cap** | `min(devicePixelRatio, 1.5)` on the backing stores | **the biggest by far** — fill is quadratic in the cap, so 2.0 → 1.5 is ~44% fewer pixels, and on a soft map it is nearly invisible |
| **2 · traffic density** | fewer signals in flight (§11.5) | large, and already a dial |
| **3 · glow radius and layers** | fewer bloom stops, smaller capped radius | large; blurred fill is the most expensive ink on the map |
| **4 · dendrite generations** | two orders instead of three | moderate, and it costs the most distinctive thing on screen — take it late |
| **5 · strand count** | one strand per wire instead of two or three | moderate; bundles stop reading as bundles |
| **6 · sub-pixel ribbon width** | widen the AA fade band | small; take it last |

Four named tiers are plenty:

```js
const TIER = {
  full:   { dpr: 2.0, traffic: 0.35, glow: 1.0,  gens: 3, strands: 3 },
  high:   { dpr: 1.5, traffic: 0.30, glow: 0.8,  gens: 3, strands: 2 },
  plain:  { dpr: 1.25, traffic: 0.20, glow: 0.55, gens: 2, strands: 2 },
  still:  { dpr: 1.0, traffic: 0.0,  glow: 0.4,  gens: 2, strands: 1 },
};
```

`still` matters more than it looks: it is the accessibility answer as well as the
slow-machine answer. Honour `prefers-reduced-motion` by starting there.

**Pick the starting tier by measuring, not by sniffing.** User agents lie about
hardware and a GPU string tells you nothing useful. Run for a couple of seconds,
take the median frame time, and step down if you are missing the display's frame
consistently:

```js
/* Median, not mean: one 300ms hitch while a font loads should not demote a
   machine that is otherwise fine. Step DOWN readily and UP reluctantly, or the
   map oscillates between tiers and the flicker is worse than the slow tier. */
if (median > frameBudget * 1.25 && tier > 0) setTier(tier - 1);
```

Then **show the person which tier they are on and let them override it.** They
know things you do not — that the fan is loud, that they are on battery, that
they are about to screen-record it. Same keyboard affordance as the traffic dial.

### 11.4 Five traps

**Trap 1 — blurred shadows on anything that repaints.** A `text-shadow` or
`filter: drop-shadow()` expands the paint invalidation of everything it touches by
its blur radius and re-rasterises on every frame the content changes. That is
raster work, off the main thread, so a profiler showing only main-thread time
reports *nothing wrong*.

| glow on a small repainting panel | ms per repaint |
|---|---|
| 5 layers to 96px blur | **52.4** (19 fps) |
| 4 layers to 36px | 16.3 |
| **2 layers to 12px** | **9.5** |
| none | 9.0 |

Two layers at ≤12px costs 5% more than no glow at all. **Never put a
large-radius shadow on anything that redraws.**

**Trap 2 — writing to the DOM when nothing moved.** Rebuilding `transform` on
every label group every frame is hundreds of attribute writes, each invalidating
style and layout, to draw a picture identical to the last one. Keep a **motion
budget**: sum the displacement applied this frame, and if it is below epsilon with
nothing dragging or focusing, skip the DOM pass entirely. Measured effect:
continuous layout → **0 layouts in 4 seconds** at rest.

**Trap 3 — effects sized in world units.** A halo with a 34-unit radius is 34px
across at fit zoom and 231px at 3.4× on a 2× display — **46 times the pixels**,
for an effect nobody asked to grow. Cap every soft effect in **device** pixels:

```js
const GLOW_PX = 34;                                   /* never wider on screen */
const rad = Math.min(worldRadius, GLOW_PX / (cam.z * dpr));
```

Choose the cap so it is inert at fit zoom; then it can only ever remove work.

**Trap 4 — drawing what is off screen.** Read the view rectangle out of the
canvas's own transform and skip anything outside it plus a pad. The cheapest large
win available, and about fifteen lines.

```js
function viewRect(g, pad) {
  const m = g.getTransform(), s = m.a;
  return { x0: -m.e / s - pad,                       y0: -m.f / s - pad,
           x1: (g.canvas.width  - m.e) / s + pad,    y1: (g.canvas.height - m.f) / s + pad };
}
```

**Trap 5 — per-frame constants.** Damping written as `v *= 0.994` is a different
physics at 60fps than at 120fps, and the map will visibly twitch for a minute
after a hard drag on a slow machine. Everything time-dependent goes per *second*:

```js
v *= Math.pow(0.994, dt * 120);          /* damping */
k  = 1 - Math.exp(-rate * dt);           /* eases */
if (speed < 4 /* px per second */) settled = true;
```

And **do not share a `dt` clamp between the physics and the camera.** The physics
clamp exists to stop a spring exploding after a stall; applied to an ease it makes
every animation four times longer on a slow frame — which causes more slow frames.

### 11.5 Build once, draw many

Anything independent of position can be built once and reused:

- **Draw a body at the origin and `translate()` to place it.** Paths and gradients
  built at the origin are position-independent, so they cache per *radius* instead
  of per node — and a map has far fewer distinct radii than nodes.
- **Memoise `rgba()` string construction.** Trivial per call, enormous in aggregate
  when it happens ten thousand times a frame.
- **Hoist a shared alpha onto `globalAlpha`.** If every alpha in a routine is the
  same per-instance factor times a constant, multiply once on the context and drop
  it from the strings. Exactly equivalent, and it makes the cache key
  position-independent.

**Batching only helps when the key actually repeats.** An attempt to bucket
traffic tails by colour measured 3% *slower*: trail alpha varies per segment *and*
per instance, so nearly every segment got a bucket of its own. Count the distinct
keys before you build the buckets.

### 11.6 Traffic is the throttle

Impulses and sparks scale with nothing but taste, which makes them the right place
to spend and the right place to save. Give the person a dial, and stand it down
automatically whenever the frame comes under pressure:

| situation | traffic |
|---|---|
| at rest | the user's setting — 35% is a good default |
| dragging a body, zoomed out | 10% |
| dragging a body, zoomed past ~1.4× | 5% |
| the instant a body is opened | 5%, until it settles |
| settled in the opened view | 25% |
| body released | back to the user's setting, whatever they chose |

Two rules make the dial actually work:

**Scale the number of signals, not their alpha.** Fading them draws exactly as
many pixels for exactly as much cost and merely makes them dimmer. The reference
build shipped that mistake and the dial looked broken — the frame rate did not
move until traffic hit zero.

**Let the person override the automatic value while it is engaged.** They will
want to hold a node at full zoom and turn traffic up to see what it costs. An
automatic stand-down that cannot be overridden is untestable.

### 11.7 The budget, as a checklist

The zeros are real invariants — hit those. The rest are shapes to aim at, and
the millisecond figures scale with the machine and the map.

| item | target | kind |
|---|---|---|
| layouts, idle | **0** | invariant |
| DOM attribute writes, idle | **0** | invariant |
| CSS or SMIL *continuous* animation on SVG elements | **0** | invariant |
| soft effects capped in device pixels | all of them | invariant |
| shadow layers on repainting content | ≤ 2, radius ≤ 12px | invariant |
| main thread, at rest | under ~15% of one frame | aim |
| main thread, dragging | under ~30% of one frame | aim |
| frame rate | **steady**, at whatever the display gives you | aim |
| concurrent impulses / sparks | ≤ 16 / ≤ 14 at the top tier, scaled below | aim |

Expressed as a fraction of the frame rather than in milliseconds, the two aims
hold at 60Hz and at 120Hz and on a laptop, which the absolute numbers did not.
If you are over them, **drop a quality tier before you optimise** — it is one
line and it is what the tiers are for.

The `layouts, idle: 0` line means **the map's own DOM pass**, not the whole
document. The debug readout this same document asks for repaints its text a few
times a second and that alone is ~8 layouts/second at rest; `contain: strict`
scopes the layout but does not eliminate it. Measure the property you actually
care about instead of inferring it: monkey-patch `SVGElement.prototype
.setAttribute` and assert the counter stays at zero while nothing moves.

That other zero means **continuous** animation — keyframes and SMIL that repaint
every frame forever. A one-shot `transition` on a state change (a tier-2 label fading in
on hover, a body dimming when another is opened) is a bounded handful of frames
and is fine; §7.5's warning is about the hundreds-of-keyframes case.

### 11.8 How to measure without fooling yourself

**A synchronous draw loop never captures rasterisation.** Call your draw function
2000 times in a row and you have measured JS and command recording; the GPU
finishes long after the timer stopped. Use that deliberately — to isolate JS,
draw to a **1×1 canvas**: same commands, no fill.

**To find which layer is expensive, turn layers off in the live page.** Not in a
harness — in the page, on the person's own machine, behind a keyboard toggle. The
reference build guessed wrong at the fill bottleneck three times from synthetic
benchmarks and found it in thirty seconds with a toggle. A software rasteriser
inverts the tradeoffs, so a headless harness will confidently tell you the
opposite of the truth.

**Trust a bisect over an argument, including your own.** Two well-reasoned
optimisations in the reference build — moving halos to a GPU sprite, and shrinking
the glow buffer to a quarter — each measured as no better or slightly worse. The
reasoning was sound; the premise, that halo fill was the bottleneck, was false.
Only measurement said so.

Cost model, harnesses and the capability-toggle design are in
`references/performance-and-capability.md`; the GPU layer in
`references/webgl-weft.md`.

---

## §12 · Verification — how to not ship a lie

The reference build shipped a broken feature **twice** because the test exercised
something other than what a person does.

**Drive the real device, not the DOM.** `el.dispatchEvent(new MouseEvent(…))`
bypasses hit-testing, pointer capture and event retargeting — exactly the
machinery that breaks. Use real input events through the debugging protocol.

**Launch Chrome with `--remote-allow-origins=*`.** Since M111 Chrome rejects
debugger WebSocket connections that carry an `Origin` header, and every Node and
Python client sends one. Without the flag you get "connection refused" or "no page
target" — an error that describes nothing about the real cause, and that a retry
loop will happily swallow for several minutes.

**Sampling a WebGL layer needs care, and the naive way returns zeros.** Calling
`getContext('webgl2', {preserveDrawingBuffer: true})` on a canvas that already has
a context **returns the existing context and silently ignores the attribute**, and
without that flag the drawing buffer is cleared at composite — so `readPixels`
returns all zeros, which reads as "this layer draws nothing". Either sample inside
a `requestAnimationFrame` callback registered *after* the app's, in the same
frame, or copy the canvas with `drawImage` into a 2D context. This is §13's
"a harness that returns zero for everything looks like it works" happening on the
very first check.

**Assert geometry, not classes.** "A class was applied" passes on a feature that
renders nothing. Assert that the opened body is within 70px of centre, that its
links form a ring of near-equal radius, that the radius spread is under 85% of
the mean, and that they are all on screen.

**Sample the canvas to prove motion — over a dozen frames, not two.** Count lit
pixels and hash a positional signature, then assert that the peak count is
non-zero and that the signatures are not all identical. Two frames is not enough
and it will fail on a working build: traffic is sparse by design and stands down
to 5% during gestures, so a single frame can legitimately be empty. Sample the
*resting* view, before any gesture, and take the peak.

**When a test fails, suspect the test's own timing first.** A double-click
verification failed for two rounds because each protocol input is a separate
round-trip — the presses were 618ms apart, outside a 400ms window. The feature
had been correct the whole time.

### The nine checks

A living brain is finished when all nine of these pass against the real page,
driven through the browser's debugging protocol:

1. **The layer stack exists** — every expected canvas and the SVG overlay are in
   the document.
2. **The wire layer draws** — sample it and count lit pixels. Thousands, not zero.
3. **The label overlay is populated, and bodies are actually lettered.** Counting
   groups is not enough: with a tier system the tier-2 labels sit in the DOM at
   opacity 0, so a group count cannot fail even if R3 dropped every visible
   label. Count groups *and* count visible non-empty text.
4. **A body follows the cursor** — press on it, move 100px, assert it moved ~100px.
5. **It springs back** — release, wait for settle, assert it is near home.
6. **The wheel zooms** — the camera transform changes, and *every* layer changes
   with it.
7. **Double-click rearranges** — the opened body's neighbours form a ring.
8. **Traffic animates** — the traffic canvas's lit-pixel count differs across two
   samples a second apart.
9. **No console errors and no uncaught exceptions** — including *during* a
   gesture. Ship a favicon (an inline SVG data URI is enough) before you run this,
   or a 404 for `/favicon.ico` will fail it on every static build. Fix the page,
   never the check.
10. **Nothing from an excluded directory reaches the page.** The single most
   consequential thing to get wrong (§0.3), and the one nobody thinks to assert.
   Walk the excluded directories and check that no **full relative path** appears
   in any served byte — the HTML, every script, every JSON it fetches.

   **Test paths, never basenames.** Real vaults reuse filenames across
   directories; one test corpus had `notes/n-06.md` and `private/health/n-06.md`.
   A basename audit on that produced five confident false positives, which is the
   §13 failure — measuring something other than what you meant — landing on the
   check that matters most.

All twelve are implemented in `references/verify.mjs`. Run that rather than
writing your own; if you do write your own, read that one first for the three
traps below.

Check 9 earns its place. A `ReferenceError` thrown inside a wheel handler aborts
the rest of that handler, so the canvases zoom and the SVG labels do not, and the
page looks merely *odd* rather than broken. The reference build shipped exactly
that and caught it in a screenshot, not a test.

**Never drop a check when you rewrite the harness.** A harness testing four
features and silently missing the fifth will go green on a feature that no longer
exists.

---

## §13 · Pitfalls that will bite you

In roughly the order they are likely to hit you.

### A secondary node with one link can never lean inward

`references/layout-and-render.md` asks the secondary population to sit 1.15–1.3×
tighter than the primary and lean 30–50px inward. **Four independent builds
failed to hit that, two of them after sweeping 36 and 54 parameter combinations,
and all four concluded the constants were wrong.** They were not.

A degree-1 node on a spring hangs *outside* its parent by construction — there is
nothing on the other side of it to balance against. No force constant fixes that,
because it is a property of the graph. Attach each capability to **two or three**
topics and it settles at their centroid, which is inward of all of them, and the
target becomes reachable without touching a single constant. Measured on two
libraries after the change: lean **+16.8px** and **+48.0px**, from −8.6 and −62.

**Fix the graph before you tune the forces.** The same lesson applies to noise:
a project→topic edge resting on 4 shared notes out of 43 is not a relationship,
and a handful of them make the layout untunable. `extract.py` filters those on a
proportional share, and one build reported that adding that single filter took
the *same* 54-cell sweep from zero viable cells to a clean winner.

And note the corollary for spread: on two real libraries the identical constant
produced 1.09 and 1.52, out of band in **opposite** directions. Lean is the
meaningful measurement. Spread is a description of the graph, not a target.

### Zoom balloons the labels even if depth is a re-layout

§1.4 R6 says making "open" a re-layout rather than a magnification sidesteps the
counter-scaling problem. It sidesteps it *for opening*. Wheel zoom to 3.4×
(§8.2) still scales the SVG layer and every glyph in it, so you need the
counter-scale anyway.

Two details. The factor is **`fitZ / z`, not `1 / z`** — `1/z` makes labels
microscopic at fit zoom. And put the counter-scale on an *inner* element:
position the outer `<g>` with a transform attribute and scale an inner one, or a
label's own subtitle and its halo stroke drift apart from its title as you zoom,
because the block's internal geometry stays in world units.

### An edge has no hit target unless you build one

§4.3 asks for inspectable edges — click a wire, see the shared notes. But §6.1
puts the wires on the GPU and makes every non-SVG layer `pointer-events: none`,
so nothing in the design can receive that click. You need a fifth element class:
transparent stroke strips in the SVG layer, sampled from the shared `curve()` and
rebuilt on motion alongside the label transforms. Budget for it; it is real
architecture the layer table omits.

While testing it: a curved path's bounding-box centre **is not on the path**.
Sample with `getPointAtLength` and confirm with `elementFromPoint` before
dispatching a click, or the test misses by design.

### Prose fed to a keyword floor matches everything

§9.1 says to place a capability by running *its own description* through the
index. The relevance floor of §1.2 keeps any token longer than two characters —
so in a sentence, `and`, `for` and `out` clear the bar and satisfy a three-term
floor against essentially every note in the vault. One build had a mushroom
identification tool anchoring confidently to *Legal Procedure*.

Stoplist the description before it meets the floor, and attach on **share of the
capability's own evidence** (≥ ~0.3) rather than an absolute overlap count — a
description returning 34 notes overlaps everything by ≥ 2. `extract.py` does both.

**CSS `transform` replaces the SVG `transform` attribute.** It does not compose.
An element with `transform="translate(x,y)"` plus a CSS keyframe animating
`transform` loses its positioning entirely and animates around the origin. Put
positioning on an outer group as an attribute and animation on an inner group
with no attribute of its own.

**`setPointerCapture` retargets everything that follows.** Capture on
`pointerdown` means `click` and `dblclick` fire on the capturing element, never
on the node. Defer capture until the pointer has actually moved.

**Force layouts expel high-mass nodes.** Centre by *degree*, not by mass.

**One set of constants cannot decide both shape and size.** Separate the force
pass from the normalisation pass.

**Decoration attached to an edge detaches when a node moves.** All node-rooted
decoration goes inside the node group.

**Sprouts starting at the full radius float in the bloom.** Start them at the
visible core radius.

**A wavefront is a flash.** Impulses travel one wire at a time.

**Backticks and `${` inside a JS template literal close it early.** If you
generate code from a template literal, use string concatenation inside the
emitted script and assert the output contains no stray backtick before writing.

**Editing a file by index boundaries deletes what you did not read.** Replacing
"everything between marker A and marker B" silently removes anything that happens
to sit between them — in the reference build this deleted the click and Escape
handlers outright. Read the region before you cut it.

**Do not pipe multi-line scripts through shell heredocs.** An apostrophe inside
`<<'EOF'` makes the shell hunt for a matching quote and report an error naming
the *shell* when the bug is in the *script*. Write the script to a file and run
the file.

**Synthetic events pass tests that real input fails.** See §12.

### Measuring the thing you think you are measuring

Five ways the reference build's own harnesses lied. Every one produced confident,
plausible output while testing nothing.

**A harness that returns zero for everything looks like it works.** A page-side
expression built inside a template literal has every backslash eaten *once by
the literal* before the page sees it — `/translate\(([-\d.]+)/` arrives as
`/translate((([-d.]+)/`, matches nothing, and the reader dutifully returns
`[0, 0]`. That reads as "the node did not move", which is a perfectly believable
test result, and it survived several rounds of debugging the *app*.

Two habits kill this class of bug:

- **Put no backslash in an injected expression.** Parse with `indexOf`/`split`
  instead of a regex, or build the pattern with `new RegExp` from a plain string.
- **Make a non-match loud.** Return `null` and throw, never `0`. A zero is
  indistinguishable from a real measurement; a null is not.

**A missing attribute is not a zero — but it is not a failure either.** A node
that has never moved has no `transform` at all. "Element present, attribute
absent" is a genuine zero; "element missing" is a broken query. Conflating them
hides both.

**Rank by clearance, not by distance.** To find the worst-spaced pair, minimise
`d − (ra + rb)`, never `d`. Sorting on centre distance finds the closest
*centres*, which on a map with a 4:1 size range is not the closest *discs* — two
small bodies 17px apart can be exactly tangent while two large ones 26px apart
overlap by 1.4. This mistake produced a confident "nothing overlaps" on a layout
with four overlapping pairs.

**Measure the body, not the bloom.** Querying "the first non-hit circle" in a
node group returns the *glow ring*, which is supposed to blend into its
neighbours. Take the smallest circle. A DOM-based overlap check reported a false
positive for several rounds on exactly this.

**Assert the property, not a proxy number you invented.** A "closest pair ≥ 26px"
bar failed a layout whose tightest pair was tangent — correct, and rejected. The
property is *do the discs overlap*; write that.

### Scripted edits fail silently

Patching a generator with search-and-replace is the right way to work on a file
this dense, and it has one failure mode that will cost you hours: **a search
string that no longer matches does nothing, and says nothing.** Two separate
physics changes in the reference build were never applied — both aimed at a
multi-line block that existed only in an earlier draft — and the mismatch went
unnoticed through many rounds of tuning parameters that were not in the file.

```python
def sub(a, b):
    global s
    assert a in s, 'NOT FOUND: ' + a[:70]      # never a silent no-op
    assert s.count(a) == 1, 'AMBIGUOUS: ' + a[:70]
    s = s.replace(a, b)
```

Assert before every replacement, and write the whole file **once at the end** so
a failed assertion leaves the original intact. Then syntax-check the generated
output before you load it — a broken emit kills the entire script, and the page
still renders its static SVG, so it looks *almost* right while nothing is wired.

---

## §14 · What to do first

If someone hands you a library and says "build me one of these":

1. **Ask the four questions in §0.** Name, two colours, where the markdown is and
   what to leave out, and — the one that matters — what they are working on right
   now. One message, defaults offered.
2. **Open `references/starter.html` in front of them.** It runs from disk with no
   build step. It is the fastest way to agree on what you are making, and it is
   the skeleton you will fill with their data.
3. **Count things.** Notes per directory, project sizes, memory files. Ten
   minutes, and it will change your assumptions.
4. **Run three topic queries by hand** for subjects you know they care about.
   Compare the hit count to the folder count. When those diverge — and they
   will — you have proved §1.1 with their own data, and everything else follows.
5. **Draw circles and labels only.** No tissue, no motion. Get the composition
   and the topic list right while they are still cheap to change.
6. Then §3, phases 4 through 7.

**The map is worth building when it tells the person something they did not
already know.** If the first static draft only confirms what they could have
listed from memory, the topic list is wrong — go back to §4.2 before adding a
single animation.
