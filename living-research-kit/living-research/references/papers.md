# Papers — PDFs into the index

The papers' findings are usually already in the vault, because the owner's research sessions wrote
synthesis documents. What is missing is the papers' **text**, so a session cannot check code against
the equation on page 7. The fix is extraction, not re-summarisation: one small file per page, inside
the vault, gitignored, indexed by the same BM25 as everything else.

## 1. Select

- Folders the owner approves, one at a time. Research folders, deep-dive folders, book folders,
  course folders.
- Dedupe by sha256. Copies of the same slide deck and the same chapter accumulate in any research tree.
- Exclude vendored documentation by path fragment: `build/`, `deps/`, `external/`, `vcpkg_installed/`,
  `.venv/`, `node_modules/`. SDK manuals and licence PDFs are not research.
- Write a manifest (path, sha, pages, keep or skip and why) for the owner to glance at. The owner ticks
  anything outside the approved folders.

## 2. Extract

Any extractor works. What matters is the output contract: text per page, with the page index and the
source path. Options, in rising order of weight:

| Extractor | Good for | Cost |
|---|---|---|
| a native text library (pymupdf, pdfium) | papers with a text layer | CPU, seconds |
| native text plus OCR on scanned pages | books and old scans | GPU or slow CPU |
| a visual parser that emits LaTeX | equation-heavy papers | GPU, a vision model per page, minutes |

One concrete option for the heavier rows: **NVIDIA NeMo Retriever**, a free local pipeline that
ingests PDFs (plus Office files, HTML and images) into a LanceDB index with page numbers, running
the OCR, table and chart models on your own GPU. Its `--method nemotron_parse` switch uses a
visual parser that reads equations and writes them as LaTeX, which is the difference between
"the balance heuristic is on page 7" and the equation itself being searchable text. Costs to know
before choosing it: on Windows it needs WSL and Python 3.12, the environment is about 11 GB, the
models about 5 GB more, and a query from cold takes about half a minute while loading the embedder.
The cheap default stays pdfium or pymupdf; reach for the parser only on the papers where symbols
matter. Its table already holds the text per page, so the page files below are a read of that
table, not a second extraction.

Run a two-paper pilot on the equation-heavy end: the same two papers through the cheap method and the
LaTeX method, equations checked by eye against the PDF. Record the rule ("parser for these, native for
the rest") and apply it per paper. The visual parser is slow enough that running it on everything is a
waste; it is worth it exactly where symbols would otherwise come out as soup.

If the extractor keeps its own index (some ship a vector store), that index is a side product. It can
stay as a deliberate tool for paraphrase searches, where the words differ from the paper's. It never
sits on the prompt hook's path, never runs as a daemon, and never holds GPU memory outside an explicit
call. Only extract when the GPU is idle if the machine's real work is GPU-bound; put the check in the
script.

## 3. Export: the page file

```markdown
---
title: "<Author Year, short title> — p.<NNN>"
kind: paper-page
provenance: external
paper: <slug>                      # <firstauthor><year>-<short-title>
source: <absolute PDF path>
sha256: <of the PDF>
page: <NNN>                        # PDF page index, not the printed number; say so
fidelity: verbatim | ocr | parse
---
<the page's text; LaTeX inline where a parser produced it>
```

Path: `Raw/papers-text/<slug>/p<NNN>.md`. Gitignore the folder: the book text never enters git. The
export is idempotent by sha, so it is safe to re-run forever. A folder of six thousand page files is
fine for FTS5; a rebuild still takes about a second per few thousand files.

Citations by page index run ahead of a book's printed numbers by its front matter. Put that offset in
the card or the slug note so nobody chases a wrong page.

## 4. What recall does with pages

- **Automatic.** A page is a note like any other. The per-folder cap keeps pages to two of the five
  hook slots, and the folder gets no curated bonus, so pages surface when a prompt shares the paper's
  vocabulary and not otherwise. A pointer reads: path, "Author Year — p.77", external, matched terms.
- **Deliberate.** The recall skill gains a papers section:
  1. **Locate:** a folder-scoped query over `Raw/papers-text/` returns the pages.
  2. **Read:** open the PDF itself by page number, so the agent sees the typeset equation rather
     than extracted symbols.
  3. **Deeper:** the dense search of the extractor's index, for paraphrase, when the GPU is free.
- **Cite.** A wiki note that uses a paper links the page file as its source. The receipt lint can then
  verify a quoted number against the page text verbatim, so claims about papers become receipted claims.

## 5. Cards, later, and only if measured

A card is one model-written note per paper or per book chapter: what it is, three to five findings,
the methods and equations named, which of the owner's subsystems it bears on, and a page map from topic
to pages. Cards add the bridge vocabulary between the owner's names for things and the paper's names,
and they give wiki notes a stable link target. They also cost a model pass over every page.

Pages alone deliver most of the automatic awareness. So: pages first, measure with the lift test
(measurement.md) using three pilot cards, and run the full digest only if the lift is real. The card
shape, if it comes:

```markdown
---
title: <paper or chapter title>
kind: paper-card
provenance: external-digest
paper: <slug>
source: <absolute PDF path>
sha256: <of the PDF>
pages: <a-b>
digested_by: <model and effort>
---
What it is: <authors, year, venue, one line>
Key findings: <3–5 bullets, one sentence each>
Methods / equations named: <...>
Bears on: <the owner's subsystems by their own names>
Page map: <topic -> Raw/papers-text/<slug>/p<NNN>.md ranges>
```

Books get one card per chapter, so a search about one subject lands on the chapter, not the book.
