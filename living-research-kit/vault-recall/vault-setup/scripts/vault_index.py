#!/usr/bin/env python3
"""BM25 search over an Obsidian vault. SQLite FTS5, no server, no embeddings, no API calls.

The index is *derived*: delete it and rebuild from the markdown at any time. The
markdown stays the only source of truth.

Lives in <vault>/.vault-recall/ (Obsidian hides dot-folders, and so does this index).
Set VAULT_PATH to point it somewhere else.

Self-healing: `query` and `slate` compare the newest note mtime and the note count
against values stored at build time and rebuild first if anything changed. A full
rebuild of a few thousand notes takes about a second.

Two read paths, different jobs. `query` is the deliberate search: you pick 2-4 terms,
FTS5 ANDs them, precision is high. `slate` is auto-recall: hand it a raw prompt and it
returns a small candidate set, each row saying WHY it surfaced, for the reader to triage.

    python vault_index.py build
    python vault_index.py query "sourdough hydration"
    python vault_index.py query "marathon" --folder Wiki -n 5
    python vault_index.py slate "why did my last loaf come out dense?"
    python vault_index.py stats

Private folders: list vault-relative folders, one per line, in ignore.txt next to
this script. They are never indexed, so they can never be surfaced.
"""

import argparse
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

# Windows consoles default to cp1252 and mangle curly quotes and em-dashes on print
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

HERE = Path(__file__).resolve().parent
VAULT = Path(os.environ.get("VAULT_PATH") or HERE.parent).resolve()
DB = HERE / "index.db"
IGNORE_FILE = HERE / "ignore.txt"

# every dot-folder (.obsidian, .git, .trash, this tool's own folder) is skipped too
SKIP_DIRS = {"node_modules", "__pycache__"}
EXTS = {".md", ".markdown", ".txt"}

FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n", re.S)
TITLE_FM = re.compile(r"^title:\s*(.+)$", re.M)
H1 = re.compile(r"^#\s+(.+)$", re.M)
WIKILINK = re.compile(r"\[\[([^\]|#]+)")


def ignored_dirs():
    try:
        lines = IGNORE_FILE.read_text(encoding="utf-8").splitlines()
    except OSError:
        return set()
    return {l.strip().strip("/").replace("\\", "/") for l in lines
            if l.strip() and not l.lstrip().startswith("#")}


def split_note(text):
    """Return (title, tags, body) — frontmatter separated so it can be searched apart."""
    fm, body = "", text
    m = FRONTMATTER.match(text)
    if m:
        fm, body = m.group(1), text[m.end():]
    title = ""
    if fm:
        t = TITLE_FM.search(fm)
        if t:
            title = t.group(1).strip().strip("\"'")
    if not title:
        h = H1.search(body)
        title = h.group(1).strip() if h else ""
    tags = " ".join(re.findall(r"[\w/-]+", fm)) if fm else ""
    return title, tags, body


def note_paths():
    skip_rel = ignored_dirs()
    for root, dirs, files in os.walk(VAULT):
        rel = Path(root).relative_to(VAULT).as_posix()
        prefix = "" if rel == "." else rel + "/"
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS
                   and prefix + d not in skip_rel]
        for f in files:
            if Path(f).suffix.lower() in EXTS:
                yield Path(root) / f


def iter_notes():
    for p in note_paths():
        try:
            yield p, p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue


def corpus_state():
    """(note_count, newest_mtime) across everything the index would hold."""
    n, newest = 0, 0.0
    for p in note_paths():
        try:
            m = p.stat().st_mtime
        except OSError:
            continue
        n += 1
        newest = max(newest, m)
    return n, newest


def connect():
    c = sqlite3.connect(DB)
    c.execute("PRAGMA journal_mode=WAL")
    return c


def build():
    # Snapshot the corpus BEFORE reading it: a note written mid-build then lands on the
    # "stale" side and the next query picks it up, instead of being silently missed.
    live_n = corpus_state()[0]
    # ponytail: delete-and-rebuild; two sessions rebuilding at the same instant can collide
    # on Windows file locks (the hook swallows it, the next prompt retries). Build into a
    # temp file + os.replace if that ever shows up in practice.
    for f in (DB, Path(str(DB) + "-wal"), Path(str(DB) + "-shm")):
        if f.exists():
            f.unlink()
    c = connect()
    try:
        # porter stemming so "baking" matches "bake"
        c.execute(
            "CREATE VIRTUAL TABLE notes USING fts5("
            "  path UNINDEXED, title, tags, body,"
            "  tokenize='porter unicode61 remove_diacritics 2')"
        )
    except sqlite3.OperationalError as e:
        c.close()
        raise SystemExit(f"this Python's SQLite has no FTS5 ({e}). Install Python from "
                         "python.org (its SQLite includes FTS5) and retry.")
    n = chars = 0
    rows = []
    stems = {}          # filename stem -> path, for resolving [[wikilinks]]
    raw_links = []      # (src_path, link_text) before resolution
    for p, text in iter_notes():
        title, tags, body = split_note(text)
        rel = p.relative_to(VAULT).as_posix()
        rows.append((rel, title, tags, body))
        stems.setdefault(rel.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower(), rel)
        for m in WIKILINK.findall(body):
            raw_links.append((rel, m.strip().lower()))
        n += 1
        chars += len(text)
        if len(rows) >= 500:
            c.executemany("INSERT INTO notes VALUES (?,?,?,?)", rows)
            rows.clear()
    if rows:
        c.executemany("INSERT INTO notes VALUES (?,?,?,?)", rows)
    c.execute("INSERT INTO notes(notes) VALUES('optimize')")
    # the [[wikilink]] graph, stored so `slate` can walk it without re-reading every note
    c.execute("CREATE TABLE links(src TEXT, dst TEXT)")
    c.executemany("INSERT INTO links VALUES (?,?)",
                  {(s, stems[t]) for s, t in raw_links if t in stems and stems[t] != s})
    c.execute("CREATE INDEX links_src ON links(src)")
    # staleness compares the live corpus against these, not the db file's own mtime
    # (SQLite touches that on reads)
    c.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)")
    c.execute("INSERT INTO meta VALUES ('built_at', ?), ('note_count', ?)",
              (repr(time.time()), str(live_n)))
    c.commit()
    c.close()
    print(f"indexed {n} notes, {chars/1_048_576:.1f} MB (~{chars//4:,} tokens) -> {DB}")


def is_stale():
    """True when the index no longer matches the corpus (or doesn't exist)."""
    if not DB.exists():
        return True
    c = None
    try:
        c = sqlite3.connect(DB)
        meta = dict(c.execute("SELECT key, value FROM meta").fetchall())
        built_at = float(meta["built_at"])
        indexed_n = int(meta["note_count"])
    except (sqlite3.Error, KeyError, ValueError):
        return True
    finally:
        if c is not None:
            c.close()  # a leaked handle makes the rebuild's unlink fail on Windows
    live_n, newest = corpus_state()
    return live_n != indexed_n or newest > built_at


def ensure_fresh():
    if is_stale():
        build()


def sanitize(terms):
    """FTS5 MATCH is its own grammar; quote every token so punctuation can't break it."""
    toks = re.findall(r"[\w'-]+", terms)
    if not toks:
        raise SystemExit("no searchable terms")
    return " ".join('"%s"' % t.replace('"', '""') for t in toks)


# title and tags weighted above body: a term in the title is a stronger signal
BM25 = "bm25(notes, 0.0, 8.0, 4.0, 1.0)"


def query(terms, limit, folder, no_refresh=False):
    if no_refresh:
        if not DB.exists():
            raise SystemExit("no index — run: vault_index.py build")
    else:
        ensure_fresh()
    c = connect()
    sql = (f"SELECT path, title, {BM25} AS score,"
           "       snippet(notes, 3, '>>', '<<', ' … ', 14)"
           "  FROM notes WHERE notes MATCH ?")
    args = [sanitize(terms)]
    if folder:
        sql += " AND path LIKE ?"
        args.append(folder.rstrip("/") + "/%")
    sql += " ORDER BY score LIMIT ?"
    args.append(limit)
    rows = c.execute(sql, args).fetchall()
    c.close()
    if not rows:
        print("no matches")
        return
    for path, title, score, snip in rows:
        print(f"\n{path}   [{score:.2f}]")
        if title:
            print(f"  {title}")
        print("  " + " ".join(snip.split())[:300])


# ---------------------------------------------------------------- slate mode
#
# `query` wants 2-4 precise terms. Feeding it a whole conversational prompt makes a
# 17-way AND that only long rambling notes satisfy. `slate` instead runs many cheap
# probes into the same index, fuses them by Reciprocal Rank Fusion, expands once using
# the vault's own vocabulary and one hop along [[wikilinks]], then spreads the picks
# across folders. It trades precision for coverage on purpose: roughly 1 candidate in 6
# is off-topic, which is why every row says why it surfaced.

# Curated notes outrank bulk captures. Edit to match your own folder names.
TIER_BONUS = (("Wiki/", 1.35),)

STOPWORDS = set("""a an the and or but if is are was were be been being am can could do does
did doing have has had having i you he she it we they me my mine your yours our ours their
them this that these those to of in on at for with about from by as into over under again
further then once here there when where why how all any both each few more most other some
such no nor not only own same so than too very s t just don should now get got make made
want need help please lets let thing things stuff look looking see seeing think thinking
know knowing maybe really actually basically kind sort like ok okay yeah yes will would may
might must shall one two also new use used using via per its it's we're don't end top out up
down left right first last next set add note""".split())


def _docfreq(c, cache, term):
    if term not in cache:
        try:
            cache[term] = c.execute(
                'SELECT count(*) FROM notes WHERE notes MATCH ?', ('"%s"' % term,)
            ).fetchone()[0]
        except sqlite3.Error:
            cache[term] = 0
    return cache[term]


def _content_terms(c, cache, n_docs, text, df_cap=0.25):
    """Words worth probing on: not stopwords, and rare enough to discriminate."""
    out = []
    for t in re.findall(r"[a-z][\w'-]{2,}", (text or "").lower()):
        if t in STOPWORDS:
            continue
        d = _docfreq(c, cache, t)
        if 0 < d <= max(2, n_docs * df_cap):   # floor of 2: a brand-new vault still recalls
            out.append(t)
    return out


def _probe(c, expr, limit):
    try:
        return [r[0] for r in c.execute(
            f"SELECT path, {BM25} s FROM notes WHERE notes MATCH ? ORDER BY s LIMIT ?",
            (expr, limit)).fetchall()]
    except sqlite3.Error:
        return []   # a term FTS5 can't parse is a dropped probe, never a crash


def _frontmatter_facts(path):
    """provenance / verified, read from disk: FTS5 keeps frontmatter as loose tokens."""
    try:
        text = (VAULT / path).read_text(encoding="utf-8", errors="replace")[:2000]
    except OSError:
        return ""
    m = FRONTMATTER.match(text)
    if not m:
        return ""
    bits = []
    for key in ("provenance", "verified"):
        k = re.search(rf"^{key}:\s*(.+)$", m.group(1), re.M)
        if k:
            bits.append(f"{key}: {k.group(1).strip()}")
    return " · ".join(bits)


def slate(prompt, limit=5, folder=None, no_refresh=False, as_json=False):
    if no_refresh:
        if not DB.exists():
            raise SystemExit("no index — run: vault_index.py build")
    else:
        ensure_fresh()
    c = connect()
    n_docs = c.execute("SELECT count(*) FROM notes").fetchone()[0]
    cache = {}

    seed = sorted(set(_content_terms(c, cache, n_docs, prompt)),
                  key=lambda t: cache.get(t, 0))     # rarest term first = most informative
    if not seed:
        c.close()
        print(json.dumps({"seed": [], "expanded": [], "results": []}) if as_json
              else "no searchable terms in prompt")
        return

    lists, why = [], {}

    def run(expr, tag, n=15):
        hits = _probe(c, expr, n)
        lists.append(hits)
        for h in hits:
            why.setdefault(h, set()).add(tag)

    run(" OR ".join('"%s"' % t for t in seed), "seed")
    for t in seed[:5]:
        run('"%s"' % t, t, 10)

    # Pseudo-relevance feedback: the top notes supply vocabulary the prompt lacks.
    seen = {}
    for lst in lists:
        for p in lst:
            seen[p] = seen.get(p, 0) + 1
    feedback = sorted(seen, key=lambda p: -seen[p])[:8]

    counts = {}
    for p in feedback:
        row = c.execute("SELECT title, body FROM notes WHERE path = ?", (p,)).fetchone()
        if not row:
            continue
        title, body = row
        for t in _content_terms(c, cache, n_docs, title, 0.15):
            counts[t] = counts.get(t, 0) + 6     # a title is the note's own summary
        for t in _content_terms(c, cache, n_docs, (body or "")[:6000], 0.10):
            counts[t] = counts.get(t, 0) + 1
    for s in seed:
        counts.pop(s, None)
    expanded = sorted(counts, key=lambda t: -counts[t])[:12]

    if expanded:
        run(" OR ".join('"%s"' % t for t in expanded), "expanded", 20)
        for t in expanded[:6]:
            run('"%s"' % t, "~" + t, 10)
        for s in seed[:3]:
            for e in expanded[:4]:
                run(f'"{s}" "{e}"', f"{s}+{e}", 8)

    scores = {}
    for lst in lists:
        for rank, p in enumerate(lst, 1):
            scores[p] = scores.get(p, 0.0) + 1.0 / (60 + rank)   # RRF, k=60

    # one hop along the wikilink graph — the only non-lexical signal without embeddings
    for p, s in list(scores.items()):
        for (dst,) in c.execute("SELECT dst FROM links WHERE src = ?", (p,)).fetchall():
            scores[dst] = scores.get(dst, 0.0) + s * 0.35
            why.setdefault(dst, set()).add("linked-from:" + p.rsplit("/", 1)[-1])

    for p in scores:
        for prefix, mult in TIER_BONUS:
            if p.startswith(prefix):
                scores[p] *= mult
                break

    picked, per_folder = [], {}
    for p, s in sorted(scores.items(), key=lambda kv: -kv[1]):
        if folder and not p.startswith(folder.rstrip("/") + "/"):
            continue
        parts = p.split("/")
        f = "/".join(parts[:2]) if len(parts) > 2 else parts[0]
        if per_folder.get(f, 0) >= 2:      # spread the slate across sources
            continue
        per_folder[f] = per_folder.get(f, 0) + 1
        picked.append((p, s))
        if len(picked) >= limit:
            break

    rows = []
    for p, s in picked:
        row = c.execute("SELECT title FROM notes WHERE path = ?", (p,)).fetchone()
        rows.append({
            "path": p,
            "title": (row[0] if row else "") or "",
            "score": round(s, 4),
            "facts": _frontmatter_facts(p),
            "matched": sorted(why.get(p, ()))[:5],
        })
    c.close()

    if as_json:
        print(json.dumps({"seed": seed, "expanded": expanded, "results": rows}, indent=1))
        return
    if not rows:
        print("no matches")
        return
    for r in rows:
        print(f"\n{r['path']}   [{r['score']}]")
        if r["title"]:
            print(f"  {r['title']}")
        if r["facts"]:
            print(f"  {r['facts']}")
        print(f"  matched: {', '.join(r['matched'])}")


def stats():
    if not DB.exists():
        raise SystemExit("no index — run: vault_index.py build")
    c = connect()
    n = c.execute("SELECT count(*) FROM notes").fetchone()[0]
    try:
        built = float(dict(c.execute("SELECT key, value FROM meta").fetchall())["built_at"])
        built_s = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(built))
    except (sqlite3.Error, KeyError, ValueError):
        built_s = "(unknown)"
    print(f"vault {VAULT}")
    print(f"{n} notes indexed, db {DB.stat().st_size/1_048_576:.1f} MB, built {built_s}")
    print(f"stale: {'YES — next query rebuilds' if is_stale() else 'no'}")
    per_top = {}
    for (p,) in c.execute("SELECT path FROM notes"):
        top = p.split("/", 1)[0] if "/" in p else "(root)"
        per_top[top] = per_top.get(top, 0) + 1
    for top, k in sorted(per_top.items(), key=lambda kv: -kv[1]):
        print(f"  {top:<24}{k:>6}")
    c.close()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("build")
    q = sub.add_parser("query")
    q.add_argument("terms")
    q.add_argument("-n", type=int, default=8, help="max results (default 8)")
    q.add_argument("--folder", help="restrict to a top-level folder")
    q.add_argument("--no-refresh", action="store_true",
                   help="skip the staleness check (search the index as-is)")
    s = sub.add_parser("slate", help="auto-recall from a raw prompt (coverage, not precision)")
    s.add_argument("prompt")
    s.add_argument("-n", type=int, default=5, help="candidates to return (default 5)")
    s.add_argument("--folder", help="restrict to a path prefix, e.g. Wiki/cooking")
    s.add_argument("--no-refresh", action="store_true")
    s.add_argument("--json", action="store_true", help="structured output, for hooks")
    sub.add_parser("stats")
    a = ap.parse_args()
    if a.cmd == "build":
        build()
    elif a.cmd == "query":
        query(a.terms, a.n, a.folder, a.no_refresh)
    elif a.cmd == "slate":
        slate(a.prompt, a.n, a.folder, a.no_refresh, a.json)
    else:
        stats()
