# -*- coding: utf-8 -*-
"""Turn a markdown library into a living brain's data model.

Edit the CONFIG block, run it, get a JSON file the renderer loads. Nothing else
in the pipeline needs writing.

    python extract.py --seed     propose topic queries from the corpus, then stop
    python extract.py --check    run the diagnostics and print the tables, then stop
    python extract.py            the full extract -> brain.json

Every rule this file enforces was learned by getting it wrong. The comments say
which, so you can tell a deliberate choice from an arbitrary one. SKILL.md has
the reasoning; this has the implementation.

Requires: python 3.8+ with sqlite3 compiled with FTS5 (the standard build is).
"""
import json, math, os, re, sqlite3, sys, unicodedata
from collections import Counter, defaultdict

# ══ CONFIG ══════════════════════════════════════════════════════════════════

VAULT = r"/path/to/vault"

# Directories to refuse, matched against the path relative to VAULT. Applied at
# the walker, BEFORE indexing, so an excluded note cannot reach a node, an edge,
# a shared-path list or the dump. Ask for this list before the first render.
EXCLUDE = ["private", "personal"]

SKIP = {".git", ".obsidian", ".trash", "node_modules", "__pycache__", ".venv"}

# A topic is a named query (SKILL.md §1.1). 4-6 discriminating terms each.
# Run --seed to get a starting list from the corpus, then edit it by hand: the
# machine can find the vocabulary, only a person can name a subject.
TOPICS = {
    # "Kelp Forests": "kelp macrocystis holdfast stipe frond canopy urchin",
}

# The heaviest bodies. `dirs` are working directories; `notes` are found by the
# notes' own reference to the project, which is what actually connects them.
PROJECTS = {
    # "kelp-atlas": {"dirs": ["projects/kelp-atlas"], "sub": "field guide"},
}

# The second population. If the person has none, invent a plausible roster and
# say on the page that you did — the two-colour contract needs both to exist.
CAPABILITIES = {
    # "spore-key": "identify a mushroom from gill cap spore print habitat",
}

OUT = "brain.json"
WORLD = (1120.0, 860.0)          # nominal layout space; the camera fits content

MIN_OVERLAP = 2                  # 2 for a small library, 3-4 for a large one
EDGE_CAP = 40                    # caps EDGES only. Never mass. See hits().
TERM_FLOOR = 3                   # distinct query terms a note must carry
MERGE_AT = 0.80                  # Jaccard above this is one subject, two labels
PROJECT_EDGE_SHARE = 0.12        # a project edge needs this share of its notes
CAP_ATTACH_SHARE = 0.16          # a capability attaches on share of ITS evidence
CAP_MIN_LINKS = 2                # ...and needs at least this many. See below.

# Why CAP_MIN_LINKS exists, and why it is the answer to a problem four separate
# builds could not solve by tuning:
#
# A degree-1 node on a spring hangs OUTSIDE its parent by construction -- there
# is nothing on the other side of it. So a capability with one link can never
# satisfy the "leans 30-50px inward" target no matter what you do to the force
# constants. One build swept 36 combinations and another swept 54; neither found
# a cell satisfying both spacing bands, and both concluded the constants were at
# fault. They were not. A capability linked to TWO OR THREE topics settles at
# their centroid, which is inward of all of them, and the target becomes
# reachable without touching a single constant.
#
# Fix the graph before you tune the forces.

# Repulsion mass multiplier for everything that is not a topic. The one global
# lever for how tightly the secondary population sits, and the only one you
# should reach for. Lower = tighter.
#
# `measure()` prints spread and lean after every build. Aim for lean POSITIVE
# (inward) and spread anywhere in 1.1-1.5. Do not chase a single number: on two
# real libraries the same constant produced 1.09 and 1.52, out of band in
# OPPOSITE directions, because spread depends on the shape of the graph and not
# on this value. Lean is the meaningful one; spread is a description.
NON_TOPIC_REPULSION = 1.7

# Words that clear len>2 but carry no meaning. Needed because capability
# placement runs a PROSE description through a keyword floor: without this,
# "and"/"for"/"out" satisfy the three-term rule against every note in the vault
# and every tool anchors to every topic.
STOP = set("""the and for out with from into that this than then they them their
its it is was are were be been being has have had not but all any can could
will would should may might must one two use used using make makes made get
gets got new old own see seen say said how why what when where which who whom
about above after again against because before below between both during each
few more most other some such only same so too very just also over under off
down up on in at by to of a an or if as we you your i""".split())


# ══ THE INDEX ═══════════════════════════════════════════════════════════════

def excluded(rel):
    """True if this relative path is under an excluded directory.

    Match on path SHAPE, never on basename. Vaults reuse filenames across
    directories -- `notes/n-06.md` and `private/health/n-06.md` both exist in
    real libraries -- so a basename test produces confident false positives in
    an audit and false negatives here.
    """
    parts = rel.split("/")
    return any(p in EXCLUDE for p in parts[:-1]) or parts[0] in EXCLUDE


def build_index(vault):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE VIRTUAL TABLE notes USING fts5(path, title, body)")
    n, refused = 0, 0
    for root, dirs, files in os.walk(vault):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for f in files:
            if not f.lower().endswith(".md"):
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, vault).replace("\\", "/")
            if excluded(rel):
                refused += 1          # refused before any read_text
                continue
            try:
                with open(full, encoding="utf-8", errors="ignore") as fh:
                    text = fh.read()
            except OSError:
                continue
            m = re.search(r"^#\s+(.+)$", text, re.M)
            db.execute("INSERT INTO notes VALUES (?,?,?)",
                       (rel, (m.group(1).strip() if m else os.path.splitext(f)[0]), text))
            n += 1
    db.commit()
    return db, n, refused


def fts(query):
    """A topic query as FTS5 syntax: every term quoted, all of them ORed.

    Two details that fail SILENTLY and cost every builder of this map an hour:

    * The implicit operator is AND. Passing `kelp holdfast stipe frond` straight
      to MATCH asks for notes containing all four. On a real vault that returns
      almost nothing, with no error -- and you conclude your queries are bad.
    * An unquoted term with a hyphen or apostrophe is a parse error: `o-ring`
      parses as `o NOT ring`.
    """
    terms = [t for t in re.split(r"\s+", query.strip()) if t]
    return " OR ".join('"%s"' % t.replace('"', "") for t in terms)


def raw_hits(db, query, limit=None):
    sql = ("SELECT path FROM notes WHERE notes MATCH ? "
           "ORDER BY bm25(notes, 0.0, 3.0, 1.0)")
    args = [fts(query)]
    if limit:
        sql, args = sql + " LIMIT ?", args + [limit]
    return [r[0] for r in db.execute(sql, args)]


def hits(db, query, limit=None, floor=None):
    """Paths for a topic query, ranked, with the relevance floor applied.

    THE FLOOR APPLIES EVERYWHERE -- mass and edges alike. Only the *cap* is
    edges-only. Getting this backwards two different ways has bitten builders:

    * Cap the count before sizing and every large topic comes back at exactly
      the cap: identical radii, a flat map, §1.3 silently deleted.
    * Skip the floor when sizing and a topic's mass becomes the number of notes
      containing ANY ONE of its words. One measured build had a topic at 117 raw
      against 59 floored. Sizing a body by its commonest word is exactly the lie
      §1.1 exists to prevent.
    """
    floor = TERM_FLOOR if floor is None else floor
    terms = [t.lower() for t in re.split(r"\s+", query.strip())
             if len(t) > 2 and t.lower() not in STOP]
    keep = []
    for path in raw_hits(db, query):
        body = db.execute("SELECT title || ' ' || body FROM notes WHERE path=?",
                          (path,)).fetchone()[0].lower()
        if sum(1 for t in terms if t in body) >= floor:
            keep.append(path)
            if limit and len(keep) >= limit:
                break
    return keep


def jaccard(a, b):
    A, B = set(a), set(b)
    return len(A & B) / max(len(A | B), 1)


# ══ DIAGNOSTICS ─ run these before you draw anything ════════════════════════

def seed_topics(db, k=18):
    """Propose topic queries from the corpus, so you are not staring at a blank
    page. Co-occurrence over the mid-frequency vocabulary: terms that are common
    enough to matter and rare enough to discriminate."""
    df, docs = Counter(), []
    for (title, body) in db.execute("SELECT title, body FROM notes"):
        toks = set(t for t in re.findall(r"[a-z][a-z\-]{2,}", (title + " " + body).lower())
                   if t not in STOP)
        docs.append(toks)
        df.update(toks)
    N = len(docs)
    voc = [w for w, c in df.items() if 0.02 * N <= c <= 0.35 * N]
    voc = sorted(voc, key=lambda w: -df[w])[:220]
    idx = {w: i for i, w in enumerate(voc)}
    co = defaultdict(int)
    for toks in docs:
        present = sorted(idx[w] for w in toks if w in idx)
        for i, a in enumerate(present):
            for b in present[i + 1:]:
                co[(a, b)] += 1
    seeds, used = [], set()
    for (a, b), c in sorted(co.items(), key=lambda kv: -kv[1]):
        if len(seeds) >= k:
            break
        if a in used or b in used or c < max(3, 0.03 * N):
            continue
        group = [voc[a], voc[b]]
        used.update((a, b))
        for (x, y), c2 in sorted(co.items(), key=lambda kv: -kv[1]):
            if len(group) >= 6:
                break
            for p, q in ((x, y), (y, x)):
                if voc[p] in group and q not in used and c2 >= max(2, 0.02 * N):
                    group.append(voc[q]); used.add(q); break
        seeds.append(group)
    return seeds


def duplicate_report(sets):
    """The check that actually catches an over-split topic list.

    Average degree does NOT catch it: a family of three synonyms forms a clique
    with a perfectly healthy degree. Two independent builds each shipped ~30
    labels over ~13 subjects with degree sitting at 4.3-5.0 the whole time; one
    had three labels returning the byte-identical note set.
    """
    rows, names = [], sorted(sets)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            j = jaccard(sets[a], sets[b])
            if j >= 0.5:
                rows.append((j, a, b))
    return sorted(rows, reverse=True)


# ══ LAYOUT ══════════════════════════════════════════════════════════════════

def layout(nodes, edges, world, iters=1000, seed=20260808):
    """Force pass, then a positional contact pass, then normalisation.

    A direct port of the pass in layout-and-render.md §1. Do not improvise here:
    four independent builds transcribed that version and all four got a good
    composition on the first run. Every constant below earns its place.

    Seeded, so the composition is identical on every reload -- you cannot tune
    what moves under you. Traffic must NOT share this generator: one stream
    driving many correlated decisions puts the rare events on a lattice.
    """
    st = [seed]

    def rnd():
        st[0] = (st[0] * 1664525 + 1013904223) % 4294967296
        return st[0] / 4294967296.0

    def rr(a, b):
        return a + rnd() * (b - a)

    W, H = world
    at = {n["id"]: n for n in nodes}
    deg = Counter()
    for e in edges:
        deg[e["a"]] += 1; deg[e["b"]] += 1

    # Repulsion mass. The class multiplier is the global lever for the secondary
    # population -- it is how you tighten capabilities without giving them a
    # force regime of their own.
    for n in nodes:
        n["m"] = pow(n["r"], 1.4) * (3.0 if n["cls"] == "topic" else NON_TOPIC_REPULSION)

    # Rest length DECREASES with weight: a heavy link sits closer and pulls
    # harder. Getting this monotonicity backwards spreads the strongest
    # relationships furthest apart, which reads as a graph with no structure.
    springs = [(e["a"], e["b"], 158.0 + 300.0 / (e["w"] + 1.0),
                0.009 + e["w"] * 0.0014) for e in edges]

    for i, n in enumerate(nodes):          # seed on a ring, not at a point
        a = (i / len(nodes)) * 6.283 + rr(-0.2, 0.2)
        rad = 0.0 if n.get("pole") else 170.0 + rr(-40.0, 110.0)
        n["x"] = W / 2 + math.cos(a) * rad
        n["y"] = H / 2 + math.sin(a) * rad * 0.86
        n["vx"] = n["vy"] = 0.0

    for it in range(iters):
        cool = 1.0 - it / iters

        for i in range(len(nodes)):
            a = nodes[i]
            for j in range(i + 1, len(nodes)):
                b = nodes[j]
                dx, dy = b["x"] - a["x"], b["y"] - a["y"]
                d2 = dx * dx + dy * dy
                if d2 < 1.0:
                    dx, dy, d2 = rr(-1, 1), rr(-1, 1), 1.0
                d = math.sqrt(d2)
                f = (a["m"] + b["m"]) * 5.4 / d2
                # Shove when the GLOWS collide, not the cores: a body's ink
                # reaches r*1.85, so spacing on r alone lets blooms sit inside
                # one another and the labels stack.
                gap = d - ((a["r"] + b["r"]) * 1.62 + 34.0)
                if gap < 0:
                    f += -gap * 0.6
                fx, fy = dx / d * f, dy / d * f
                a["vx"] -= fx; a["vy"] -= fy
                b["vx"] += fx; b["vy"] += fy

        for (ia, ib, rest, k) in springs:
            a, b = at[ia], at[ib]
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            d = math.hypot(dx, dy) or 1.0
            f = (d - rest) * k
            fx, fy = dx / d * f, dy / d * f
            a["vx"] += fx; a["vy"] += fy
            b["vx"] -= fx; b["vy"] -= fy

        for n in nodes:
            if n.get("pole"):
                n["vx"] += (W * n["pole"][0] - n["x"]) * 0.055
                n["vy"] += (H * n["pole"][1] - n["y"]) * 0.055
            else:
                # Degree, not mass. This is the line that stops the heaviest
                # bodies being flung to the rim.
                c = 0.0010 + deg[n["id"]] * 0.00058
                n["vx"] += (W / 2 - n["x"]) * c
                n["vy"] += (H / 2 - n["y"]) * c * 1.28   # round, not oval
            # Boundary wall. A force layout has no opinion about SHAPE; without
            # this it settles into whatever diagonal smear the edges imply.
            ddx, ddy = n["x"] - W / 2, (n["y"] - H / 2) * (W / H)
            dd = math.hypot(ddx, ddy) or 1.0
            R = W * 0.44
            if dd > R:
                p = (dd - R) * 0.055
                n["vx"] -= ddx / dd * p; n["vy"] -= ddy / dd * p
            n["x"] += n["vx"] * 0.52 * cool
            n["y"] += n["vy"] * 0.52 * cool
            n["vx"] *= 0.80; n["vy"] *= 0.80

    for _ in range(120):        # contact pass: the invariant, guaranteed
        moved = 0.0
        for i in range(len(nodes)):
            a = nodes[i]
            for j in range(i + 1, len(nodes)):
                b = nodes[j]
                dx, dy = b["x"] - a["x"], b["y"] - a["y"]
                d = math.hypot(dx, dy) or 0.01
                need = a["r"] + b["r"] + 5.0
                if d < need:
                    push = (need - d) / 2.0
                    ux, uy = dx / d, dy / d
                    a["x"] -= ux * push; a["y"] -= uy * push
                    b["x"] += ux * push; b["y"] += uy * push
                    moved += push
        if moved < 0.5:
            break

    lo_x = min(n["x"] - n["r"] for n in nodes)
    hi_x = max(n["x"] + n["r"] for n in nodes)
    lo_y = min(n["y"] - n["r"] for n in nodes)
    hi_y = max(n["y"] + n["r"] for n in nodes)
    padX, padY = 74.0, 70.0     # must clear the LABELS, ~30px below a body
    s = min((W - padX * 2) / max(hi_x - lo_x, 1.0),
            (H - padY * 2) / max(hi_y - lo_y, 1.0))
    for n in nodes:             # radii are NOT scaled: spreading centres without
        n["x"] = padX + (n["x"] - lo_x) * s     # growing discs is what unstacks
        n["y"] = padY + (n["y"] - lo_y) * s     # the labels
        for k in ("vx", "vy", "m"):
            n.pop(k, None)
    return nodes


def measure(nodes, edges):
    at = {n["id"]: n for n in nodes}
    worst, pair = 1e9, None
    for i, a in enumerate(nodes):
        for b in nodes[i + 1:]:
            c = math.hypot(b["x"] - a["x"], b["y"] - a["y"]) - (a["r"] + b["r"])
            if c < worst:
                worst, pair = c, (a["id"], b["id"])
    lib = [n for n in nodes if n["cls"] != "capability"]
    cap = [n for n in nodes if n["cls"] == "capability"]
    cx = sum(n["x"] for n in nodes) / len(nodes)
    cy = sum(n["y"] for n in nodes) / len(nodes)

    def spread(g):
        return (sum(math.hypot(n["x"] - cx, n["y"] - cy) for n in g) / len(g)) if g else 0.0
    out = {"clearance": round(worst, 1), "tightest": pair,
           "overlaps": sum(1 for i, a in enumerate(nodes) for b in nodes[i + 1:]
                           if math.hypot(b["x"]-a["x"], b["y"]-a["y"]) < a["r"]+b["r"])}
    if cap and lib:
        out["cap_spread"] = round(spread(lib) / max(spread(cap), 1e-6), 3)
        # lean: how far a capability sits inside its parent's orbit. Positive is
        # inward. Requires degree >= 2 to be achievable at all -- a degree-1 leaf
        # on a spring hangs outside its parent by construction.
        lean = []
        for c in cap:
            ns = [at[e["b"] if e["a"] == c["id"] else e["a"]] for e in edges
                  if c["id"] in (e["a"], e["b"])]
            if ns:
                pr = sum(math.hypot(n["x"] - cx, n["y"] - cy) for n in ns) / len(ns)
                lean.append(pr - math.hypot(c["x"] - cx, c["y"] - cy))
        if lean:
            out["cap_lean"] = round(sum(lean) / len(lean), 1)
    return out


# ══ THE BUILD ═══════════════════════════════════════════════════════════════

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    db, n_notes, refused = build_index(VAULT)
    print("indexed %d notes, refused %d under %s" % (n_notes, refused, EXCLUDE))

    if mode == "--seed":
        print("\nproposed topic queries -- edit these, do not ship them raw:\n")
        for g in seed_topics(db):
            print('    "%s": "%s",' % (g[0].title(), " ".join(g)))
        return

    if not TOPICS:
        print("\nTOPICS is empty. Run --seed for a starting list.")
        return

    H = {t: hits(db, q) for t, q in TOPICS.items()}
    HC = {t: hits(db, q, limit=EDGE_CAP) for t, q in TOPICS.items()}

    dups = duplicate_report(H)
    print("\n%-34s %5s %5s %s" % ("topic", "hits", "raw", "top directories"))
    for t in sorted(H, key=lambda k: -len(H[k])):
        dirs = Counter(p.rsplit("/", 1)[0] if "/" in p else "." for p in H[t])
        print("%-34s %5d %5d %s" % (t, len(H[t]), len(raw_hits(db, TOPICS[t])),
              ", ".join("%s:%d" % kv for kv in dirs.most_common(3))))
    if dups:
        print("\noverlapping topic pairs (Jaccard on uncapped floored sets):")
        for j, a, b in dups:
            flag = "  <-- MERGE, one subject wearing two labels" if j >= MERGE_AT else ""
            print("  %.3f  %s / %s%s" % (j, a, b, flag))
    if any(j >= MERGE_AT for j, _, _ in dups) and mode != "--force":
        print("\nRefusing to build. Merge those, or pass --force.")
        print("Average degree will look healthy either way -- it does not catch this.")
        return
    if mode == "--check":
        return

    nodes, edges = [], []
    for t, paths in H.items():
        nodes.append({"id": re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-"),
                      "label": t, "cls": "topic", "n": len(paths),
                      "r": 7 + 1.05 * pow(max(len(paths), 1), 0.75),
                      "sub": "%d notes" % len(paths)})
    byname = {t: nodes[i]["id"] for i, t in enumerate(H)}

    for pid, spec in PROJECTS.items():
        files = 0
        for d in spec.get("dirs", []):
            full = os.path.join(VAULT, d)
            for r, ds, fs in os.walk(full):
                ds[:] = [x for x in ds if x not in SKIP]
                files += len(fs)
        # A note belongs to a project when the NOTE says so. Path containment
        # connects nothing: code repositories hold code, and the thinking about
        # them lives in the vault.
        refs = [p for (p,) in db.execute(
            "SELECT path FROM notes WHERE notes MATCH ?", ('"%s"' % pid,))]
        mass = files + len(refs)
        nodes.append({"id": pid, "label": pid, "cls": "project", "n": mass,
                      "r": 34 + pow(max(mass, 1), 0.7), "refs": refs,
                      "sub": "%d files · %d notes%s" % (files, len(refs),
                             " · " + spec["sub"] if spec.get("sub") else "")})

    for cid, desc in CAPABILITIES.items():
        nodes.append({"id": cid, "label": cid, "cls": "capability", "n": 1,
                      "r": 11 + 0.09 * 40, "desc": desc, "rep": 0.82,
                      "sub": "tool"})

    def add(a, b, w, kind):
        if a != b and w >= 1:
            edges.append({"a": a, "b": b, "w": w, "kind": kind})

    names = list(H)
    for i, a in enumerate(names):                       # topic <-> topic
        for b in names[i + 1:]:
            w = len(set(HC[a]) & set(HC[b]))
            if w >= MIN_OVERLAP:
                add(byname[a], byname[b], w, "tt")

    for pid, spec in PROJECTS.items():
        refs = set(next(n for n in nodes if n["id"] == pid)["refs"])
        for t in names:
            shared = refs & set(H[t])
            # A PROPORTIONAL floor, not an absolute one. Noise edges -- a link on
            # 4 shared notes out of 43 -- are what make the layout untunable.
            # Clean the edges BEFORE you tune the forces: one build swept 54
            # parameter combinations with none satisfying both spacing bands,
            # then added this line and the same grid produced a clean winner.
            if refs and len(shared) / len(refs) >= PROJECT_EDGE_SHARE:
                add(pid, byname[t], min(len(shared), EDGE_CAP), "pt")

    for cid, desc in CAPABILITIES.items():
        ev = hits(db, desc, floor=2)          # prose, so the stoplist does the work
        # Share of the capability's OWN evidence, not an absolute count: a broad
        # description overlaps everything by >= 2 and anchors to the whole map.
        ranked = sorted(((len(set(ev) & set(H[t])) / max(len(ev), 1), t)
                         for t in names), reverse=True)
        keep = [r for r in ranked[:3] if r[0] >= CAP_ATTACH_SHARE]
        if len(keep) < CAP_MIN_LINKS:
            keep = [r for r in ranked[:CAP_MIN_LINKS] if r[0] > 0]
        if not keep:
            print("  %s is UNANCHORED -- nothing in the library answers to it" % cid)
        for share, t in keep:
            add(cid, byname[t], max(2, int(round(share * EDGE_CAP))), "ct")

    poles = [p for p in PROJECTS if PROJECTS[p].get("pole")]
    for i, pid in enumerate(poles[:2]):
        nd = next(n for n in nodes if n["id"] == pid)
        nd["pole"] = [0.19, 0.46] if i == 0 else [0.81, 0.54]

    layout(nodes, edges, WORLD)
    m = measure(nodes, edges)
    print("\nlayout: %s" % json.dumps(m))
    if m["overlaps"]:
        print("  %d overlapping pairs -- raise the contact pass iterations" % m["overlaps"])

    shared = {}
    for e in edges:
        if e["kind"] == "tt":
            a = next(k for k in names if byname[k] == e["a"])
            b = next(k for k in names if byname[k] == e["b"])
            shared["%s|%s" % (e["a"], e["b"])] = sorted(set(HC[a]) & set(HC[b]))[:12]

    for nd in nodes:
        nd.pop("refs", None)
    out = {"world": list(WORLD), "nodes": nodes, "edges": edges, "shared": shared,
           "index": {"notes": n_notes, "refused": refused, "excluded": EXCLUDE},
           "layout": m}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1)
    print("\nwrote %s -- %d nodes, %d edges, average degree %.2f"
          % (OUT, len(nodes), len(edges), 2.0 * len(edges) / max(len(nodes), 1)))


if __name__ == "__main__":
    main()
