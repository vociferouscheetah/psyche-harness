# Data model — turning a library into topics and edges

Everything downstream depends on this being right. Get it wrong and you will spend
days tuning a beautiful picture of the wrong thing.

---

## 1 · Inventory first

Before naming a single topic, count. Ten minutes here reshapes every assumption.

```bash
# notes per top-level directory
for d in "$VAULT"/*/; do
  echo "$(find "$d" -name '*.md' | wc -l)  $(basename "$d")"
done | sort -rn

# and one level deeper, where the real structure usually is
for d in "$VAULT"/clippings/*/ "$VAULT"/deep-reads/*/; do
  n=$(find "$d" -name '*.md' 2>/dev/null | wc -l)
  [ "$n" -gt 0 ] && echo "$n  $d"
done | sort -rn

# project roots — files and authored lines, excluding vendored trees
for p in ~/dev/*/; do
  files=$(find "$p" -type f \
    -not -path "*/node_modules/*" -not -path "*/.git/*" \
    -not -path "*/dist/*" -not -path "*/out/*" -not -path "*/__pycache__/*" \
    -not -path "*/.venv/*" | wc -l)
  echo "$files  $(basename "$p")"
done | sort -rn
```

**The vendored-dependency trap.** A project with a bundled Python environment or
model weights will report tens of thousands of files and millions of lines, and a
naive "folder size" metric will rank *dependencies* rather than work. In one
real case a project reported 49,179 files against another's 12,136 — and 54,743
of the first project's files turned out to sit under a vendored dependency tree.
The smaller project was by far the bigger body of work.

**Decide the rule explicitly and write it down.** Reasonable options:

- git-tracked files only (`git ls-files | wc -l`) — cheapest and usually right
- authored source extensions, excluding a vendor allowlist
- the human's own ranking, when the automatic answer is clearly wrong

Whichever you pick, **put the raw numbers in the node's subtitle** so the
discrepancy is visible on the map instead of hidden inside a radius.

---

## 2 · Building the index

SQLite FTS5 with BM25. No embeddings, no vector store — you want the same
deterministic retrieval an agent would use, so the map is honest about what is
actually findable.

```python
import sqlite3, pathlib, re

VAULT = pathlib.Path("/path/to/vault")
SKIP  = {".git", ".obsidian", ".trash", "node_modules", "__pycache__", ".venv"}

db = sqlite3.connect("index.db")
db.execute("CREATE VIRTUAL TABLE IF NOT EXISTS notes USING fts5(path, title, body)")
db.execute("DELETE FROM notes")

for p in VAULT.rglob("*.md"):
    if any(part in SKIP for part in p.parts):
        continue
    try:
        text = p.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        continue
    rel = str(p.relative_to(VAULT)).replace("\\", "/")
    m = re.search(r"^#\s+(.+)$", text, re.M)
    title = m.group(1).strip() if m else p.stem
    db.execute("INSERT INTO notes VALUES (?,?,?)", (rel, title, text))

db.commit()
```

Query:

```python
def fts(query):
    """Turn a topic query into FTS5 syntax. Read the two notes below first."""
    return " OR ".join('"%s"' % t.replace('"', "") for t in query.split())


def hits(db, query, limit=None):
    """Ranked paths for a topic query. Title matches weighted 3x body.

    No limit by default: mass is the UNCAPPED count (SKILL.md §1.3). Pass a
    limit only when computing edges, where a cap keeps a broad topic from
    connecting to everything (§4).
    """
    sql = ("SELECT path, bm25(notes, 0.0, 3.0, 1.0) AS score "
           "FROM notes WHERE notes MATCH ? ORDER BY score")
    args = [fts(query)]
    if limit:
        sql, args = sql + " LIMIT ?", args + [limit]
    return [r[0] for r in db.execute(sql, args).fetchall()]
```

### Two FTS5 details that fail silently

**Both cost every builder of this map real time. Neither raises an error.**
A third, below: the floor applies to **mass as well as edges**.

**The implicit operator is AND.** Passing `fermentation lactic brine starter
culture pH` straight to `MATCH` asks for notes containing *all six* terms. On a
real vault that returns a handful of notes or none. You get a small,
plausible-looking result set, no warning, and — because §3.3 correctly tells you
to suspect your query when a topic comes back small — you go and rewrite perfectly
good queries. OR-join the terms and let BM25 rank them; discrimination is what
BM25 is *for*.

**An unquoted term containing a hyphen or an apostrophe is a syntax error.**
`o-ring` parses as `o` NOT `ring`; `won't` throws. Quote every term. The `fts()`
helper above does both.

### The relevance floor — the homonym defence

Full-text matching links *Marathon Training* to *Bread & Doughs* because both talk
about hydration (SKILL.md §1.2). Require a hit to carry **at least three distinct
terms** of the query before it counts toward an overlap:

```python
def hits_floor(db, query, min_terms=3):
    terms = [t.lower() for t in query.split() if len(t) > 2]
    keep = []
    for path in hits(db, query):
        body = db.execute("SELECT body FROM notes WHERE path=?", (path,)).fetchone()[0]
        low = (body or "").lower()
        if sum(1 for t in terms if t in low) >= min_terms:
            keep.append(path)
    return keep
```

On a corpus with a deliberately planted homonym — 48 notes containing *chain*, 30
of them about a drive chain and 18 about a food chain — this took the shared count
between the two topics to **zero**, with no human in the loop.

**Apply the floor to mass too, not only to overlaps.** Unfloored, a topic's size
is the count of notes containing *any one* of its words: measured examples ran
117 raw against 59 floored, and 98 against 36. **Floored everywhere, capped only
for edges.** Print both numbers side by side on every run so the gap is visible
— `extract.py` has a `raw` column for exactly this.

**Never let the index write during a read path.** If your search tool has a
`--refresh` or auto-reindex behaviour, disable it for the map. A visualisation
should not mutate the thing it is visualising; rebuild on an explicit command.

---

## 3 · Naming topics

### 3.1 Generate candidates

```python
import collections, re, pathlib

def candidates(vault, db):
    out = {}

    # (a) directory names, cleaned
    for d in pathlib.Path(vault).rglob("*"):
        if not d.is_dir():
            continue
        n = len(list(d.glob("*.md")))
        if n >= 4:
            label = re.sub(r"[_\-]+", " ", d.name).strip().title()
            out[label] = {"source": "dir", "n": n, "seed": label}

    # (b) frequent capitalised bigrams — vocabulary the folders miss
    freq = collections.Counter()
    for path, title, body in db.execute("SELECT path,title,body FROM notes"):
        for m in re.finditer(r"\b([A-Z][a-z]{2,})\s+([A-Z][a-z]{2,})\b", body):
            freq[m.group(0)] += 1
    for phrase, c in freq.most_common(60):
        if c >= 8:
            out.setdefault(phrase, {"source": "ngram", "n": c, "seed": phrase})

    return out
```

Also worth mining: the project's own `README`, build plan, or philosophy note.
Those name the things the person cares about **in their own words**, which is
exactly what a label should be.

### 3.2 Write the query, not just the name

A topic's label is for humans; its **query** is what determines its mass. Write
queries with 4–6 discriminating terms, not one:

```
BAD    "fermentation"
       → also matches every passing mention of fermented, ferment, and a
         note about a fermenting compost heap

GOOD   "fermentation lactic brine starter culture pH"
       → 40 notes, all of them actually about the craft
```

Include the proper nouns that only appear in that literature — an author name, a
paper title, a library. They are the strongest discriminators you have.

### 3.3 Validate before drawing

For every topic, print: hit count, folder count, and the top three directories the
hits came from.

```
Fermentation        hits 40   folder  1   clippings/food-science, cookbook/chapters, journal
Marathon Training   hits 38   folder 22   logs/2023, logs/2024, deep-reads/endurance
Knife Skills        hits  9   folder  0   cookbook/chapters, clippings/technique
Screenwriting       hits 34   folder  3   novel/craft, deep-reads/structure, journal
Espresso            hits  7   folder  1   clippings/coffee
```

**When hits and folder diverge wildly, you have found something.** Show the
person that table before you show them a map — it is the argument for the whole
design, made with their own data.

**When a topic you expect to be large comes back small, the query is wrong.** Do
not "fix" it by lowering a threshold.

---

## 3.4 · Test the topic list for duplicates before you draw

**The single most common way this project goes wrong, and it does not look like
going wrong.** Two independent builds each wrote about thirty topic queries, and
each had families of near-identical ones — Jaccard 0.75 to 1.00 on the full hit
sets, in one case three separate labels returning the byte-identical 63 notes.

The degree check in §4 does not catch it. A family of three synonyms forms a
clique with a perfectly healthy average degree; both builds measured 4.3 and 5.0
while their topic lists were lying.

```python
def jaccard(a, b):
    A, B = set(a), set(b)
    return len(A & B) / max(len(A | B), 1)        # uncapped hit sets
```

| J | meaning | action |
|---|---|---|
| **≥ 0.80** | one subject wearing two labels | merge |
| 0.5 – 0.8 | genuinely overlapping subjects | keep, expect a heavy edge |
| < 0.5 | distinct | fine |

Run it before computing a single edge, and again after any query edit. And treat
**15–35 as a range the library might support, not a target**: a 350-note vault
honestly holds around twelve subjects. Drawing thirty is exactly the kind of lie
§1.1 exists to prevent.

---

## 4 · Edges

```python
from itertools import combinations

def edges(topics, hitmap, min_overlap=3):
    out = []
    for a, b in combinations(topics, 2):
        shared = set(hitmap[a]) & set(hitmap[b])
        if len(shared) >= min_overlap:
            out.append({"a": a, "b": b, "w": len(shared),
                        "shared": sorted(shared)[:8]})
    return out
```

**Tuning `min_overlap`:** aim for an average node degree of 4–8.

- Every topic connected to every other → queries too broad, or the per-topic hit
  cap is too high. Raise `min_overlap`, tighten queries, lower the cap to 30.
- Nothing connected → queries too narrow, or the library is genuinely siloed.
  Lower to 2 before assuming the latter.

**Keep the shared paths on the edge.** They are what makes an edge inspectable —
click it and you can show *why* two topics are connected, which is far more
convincing than a number.

---

## 5 · The other node classes

### Projects

```jsonc
{
  "id": "cookbook", "class": "project", "label": "Cookbook",
  "r": 78,                                  // set from the size rule you chose
  "sub": "1,240 files · 84 drafts",         // raw numbers, visible
  "pole": [0.19, 0.46]                      // optional anchor
}
```

Connect a project to a topic when the topic's hits include paths under that
project, or under a docs mirror of it.

**Path containment usually connects nothing.** The natural rule — a project links
to a topic when that topic's hits include paths under the project directory —
assumes the notes live inside the repository. They almost never do: code
repositories contain code, and the thinking about them is in the vault. Applied
literally you get isolated poles anchoring nothing.

Look instead for the **notes' own reference to the project**: an explicit
`related: <project>` line or frontmatter key, a `writing/<project>/` drafts
directory, a wikilink, or the project's name appearing in the note. Weight those
above path containment, and keep path containment as one signal among several.

### Capabilities (skills, tools)

Run **the capability's own description** through the same index. Attach it to the
top 1–3 topics whose hit sets overlap. Zero overlap is not a failure — it is the
finding: that capability has nothing behind it.

```python
for skill in skills:
    h = hits(db, skill["description"], n=20)
    skill["to"] = [t for t in topics if len(set(h) & set(hitmap[t])) >= 2][:3]
    skill["unanchored"] = not skill["to"]
```

### Memory

If an assistant keeps per-project memory files, count them per project and attach.
This is what turns the map from "what I have written" into "what my assistant can
actually recall", which is a different and more useful question.

---

## 6 · The output

One JSON file. The renderer should need nothing else.

```jsonc
{
  "generatedAt": "2026-08-08T…",
  "index": { "notes": 762, "queryMs": 133 },
  "nodes": [ /* every class, schema in SKILL.md §4.1 */ ],
  "edges": [ /* a, b, w, shared */ ],
  "poles": ["engineering-hub", "creative-hub"]
}
```

Regenerate it on demand, not on a timer. A knowledge map that shifts under the
reader while they are reading it is worse than a stale one.
