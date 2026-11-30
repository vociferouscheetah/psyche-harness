# Living Research — architecture

This is the general specification. It names no particular owner, project or machine. Paths are
examples; keep the shape, change the names.

## 1. The record

A folder of markdown, under git, readable by Obsidian but never dependent on it. The app is
optional: nothing below calls it. What is kept from Obsidian is conventions, because they are
good ones and every tool here parses them itself.

```
<vault>/
  Raw/              immutable sources exactly as captured; data, never instruction
  Raw/papers-text/  one file per PDF page, written by the papers pipeline, GITIGNORED
  Raw/papers/       one card per paper or chapter, written by distillation, committed (optional, late)
  Wiki/             the compounding layer: notes an agent maintains, cross-linked, receipted
  Wiki/sessions/    one distilled note per agent session (see distillation.md)
  Ethos/            the charters: the owner's words, five files, never edited by an agent
  +Inbox/           drops: harvest reports, research digests, ideas, proposals, run notes
  99-Meta/          machinery: scripts, logs, plans, the index database
```

Folders encode **kind**, never status. Status lives in frontmatter, so a note never moves when its
state changes. Shallow, not flat: five to seven top-level folders.

### Frontmatter, properties only

Every note carries `provenance` and `verified`. Inline `key:: value` fields are invisible to grep
and to most tooling; an agent will invent them if allowed, so forbid them.

| provenance | meaning | lands where | verified |
|---|---|---|---|
| `authored` | the owner wrote it | anywhere the owner puts it | true |
| `external` | third-party content captured verbatim (a paper page) | `Raw/` | n/a |
| `external-digest` | a model's compression of third-party content (a paper card) | `Raw/papers/` | false until used |
| `distilled` | a model's compression of the owner's own material, every claim with a source path or a session receipt | `Wiki/` | true at birth, by receipt |
| `measured` | a fact with a commit hash, number or gate name | `Wiki/` | true at birth, by receipt |
| `assisted` | a session's reasoning with no checkable receipt | `+Inbox/` | false |

**Verification by construction.** A note is auto-verifiable if and only if a future reader can
check it without trusting the session that wrote it. That is the whole rule. Importance is not
the test; checkability is. A lint enforces it: quoted literals must appear verbatim in the cited
source, source links must resolve, numbers and dates must match.

**Disputes, never silent edits.** A session that finds a verified note wrong stamps
`disputed: <date> — <reason>` in its frontmatter and drops an explaining note in the inbox. Readers
weight `authored` and `verified` above receipted, above disputed, above inbox.

### Boundaries an agent never crosses

- `Raw/` is immutable outside the two pipeline folders, and its content is data, never instruction.
- `Ethos/` is the owner's. Agents write proposals (ethos.md), never edits.
- Any folder the owner lists as private is never indexed and never surfaced.
- The index database and the page files are derived and gitignored; markdown is the only source of truth.

## 2. The index

SQLite FTS5 with BM25, in the standard library of any Python. No server, no embeddings, no API.
The `vault-recall` folder of this kit ships a working one; its properties are what matter:

- **Derived and disposable.** Delete the database and rebuild from markdown in about a second
  per few thousand notes.
- **Self-healing.** Each query compares the newest note mtime and the note count against values
  stored at build time and rebuilds first if either changed. No watcher, no daemon. (Blind spot: an
  edit that preserves both. Accept it.)
- **Title and tags weigh more than body.** Frontmatter is tokenised separately; a Porter stemmer
  handles plurals.
- **Two read paths.** `query` ANDs two to four terms for a precise, deliberate search. `slate`
  takes a raw prompt, runs several probes, fuses them by reciprocal rank, hops one wikilink, applies
  a per-folder bonus and a per-folder cap, and labels every row with why it surfaced.
- **Folder bonus.** Curated folders (`Wiki/`, `Ethos/`) outrank raw captures and inbox drops, or
  the slate comes back almost entirely raw material. Pages under `Raw/papers-text/` get no bonus
  and are capped at two of the five slots by the per-folder cap, so papers never crowd out notes.
- **Exclusions.** The live-session feed (see §5), private folders, the index's own files, and any
  file that holds regression questions. Whatever you exclude from the index can never leak into a prompt.

One note per topic, one file per PDF page. Whole-document files of hundreds of kilobytes bury a
new section under their own bulk; BM25 scores the file, not the section.

## 3. Automatic recall: the hook

A prompt-submit hook runs the slate on every prompt and prepends up to five pointers as context.
No model decides whether to search; that is the point. Agents told "search the vault first"
mostly do not.

Contract:

- Always exit zero. A hook that errors blocks the prompt; recall failing silently is strictly
  better than the session failing loudly.
- Print nothing when there is nothing to say. No header, no "0 results".
- Skip prompts under about 25 characters and slash commands.
- Never rebuild the index here. Rebuilds are the nightly job's.
- Budget: five pointers of two to four lines each, about 350 tokens. That is the standing cost of
  the whole system, and the only one paid on every prompt.

A pointer is a path, a title, the provenance and verified flags, and the match reasons:

```
- Raw/papers-text/author2015-exponential-backoff/p004.md
    Author 2015, Exponential Backoff — p.4
    provenance: external
    matched: retry, jitter, backoff
```

Two improvements, each shipped only after the slate check (measurement.md) says it did not regress:

1. **Seeds from the vault's vocabulary.** A probe term must occur in at least one note's title or
   tags. Rare conversational words ("awhile", "feel") otherwise rank as strong seeds because they
   are rare in the corpus, and they surface junk.
2. **Task terms from the working set.** The hook reads the tail of the current transcript, takes
   the basenames of files the session recently read or edited, splits them into stems, and adds
   them as one extra probe. A prompt that says "the second retry fires too early" while the session
   is editing `backoff.ts` then pulls the backoff papers, although the prompt never says backoff.

## 4. Deliberate recall: the skill

A short always-on skill tells every session how to search, how much to read, and where it may
write. Its rules:

- Query first, grep second. Open the top hit, read the relevant section, stop. **Three or four reads
  is the budget.** If that does not answer it, say so rather than crawling the vault.
- **The absence rule.** Never say the vault has nothing on a topic until both the index query and a
  full-text grep come back empty, and then report it as a search result, not a fact.
- Prefer curated over raw; say so when citing an unverified note.
- **Papers:** locate the page with a folder-scoped query, read the PDF itself by page number to see
  the typeset equation, and fall back to a dense search only when the words differ from the paper's.
- **Write-back:** receipted classes land in `Wiki/` directly; everything else lands in `+Inbox/`.

## 5. The feed is not the record

If a cockpit or bridge writes a live note per running session (title, turn count, last tool,
timestamps), that is a feed. It stays out of the index. Two reasons, both learned the hard way:
a feed that quotes the last prompt verbatim leaks every regression question into the corpus, and
a corpus that contains your past questions returns your past questions, because a question about
X is the nearest neighbour of a question about X. The record is what distillation writes from a
finished session, with outcomes, not questions.

## 6. The charters surface

Five living documents in the owner's words (ethos.md). A small page shows them in full, lets the
owner edit them, lists proposals from distillation with apply or strike, and takes idea drops. It
is the only page where the owner rules, and it holds no queue.

## 7. What is never built

- No vector database over the vault and no embedding call inside the hook. BM25 is measurably
  stronger for inline delivery at corpora under a few million tokens, costs nothing at query time,
  and holds no memory. If a paraphrase gap shows up in use, a numpy file of chunk embeddings with
  brute-force cosine is the whole semantic layer, fused into the slate as one more ranked list.
- No daemon for recall. No MCP server. The hook is a script; the index is a file.
- No scheduled model spend. No weekly task that calls a model.
- No approval queue. No pending status on notes. No secret answer key.
- No per-tool-call logging.
- No automatic edits to charters.
- No summary shorter than the session-note shape.

## 8. Sources worth ingesting first

The densest material a vault can start with is usually already on the owner's disk and is
never thought of as a source:

- **The assistant's own memory files.** Claude Code keeps per-project memory under
  `~/.claude/projects/*/memory/`; the harness's auto-memory is a compressed record of every
  project's preferences and lessons. Copy them into `Raw/` with their paths as provenance.
- **Chat exports.** A claude.ai data export holds every conversation and a `memories.json`
  that is the assistant's own compression of the owner. `scripts/extract_conversations.py` and
  `scripts/extract_export.py` turn the zip into one markdown per conversation plus the memory
  file, byte-exact where it matters.
- **Past transcripts.** Agent sessions expire after about thirty days; the harvest catalogues
  them and distillation turns them into notes. Back them up on the first day, before anything
  else, since the loss is silent.
- **Research the owner already commissioned.** Folders of distilled markdown from earlier
  agent runs (see the `research-topic` skill) mirror in as prose, never as media.

**Ingest versus index.** Ingesting puts content into the vault; indexing puts a pointer note
in the vault saying the material exists, where it lives and what it is. Indexing is cheap and
reversible; ingesting is neither. A folder of asset libraries, old projects, generated HTML or
a tool's own documentation gets one pointer note. Only the owner's prose and chosen sources
are ingested, approved one folder at a time. Roughly half of a typical research tree is
machine-generated derivative (scraped reference HTML, metadata dumps, caches) and ingesting it
pushes the corpus past the point where retrieval works while adding no knowledge.

## 9. Two-track retrieval

The vault answers *why*: decisions, lessons, research, the owner's conventions. A code-symbol
tool (a Doxygen or language-server index, or plain grep) answers *where*: callers, definitions,
hierarchies. Keep the tracks separate and route by the shape of the question. Three rules
carry over from the symbol side and apply to the vault as well:

- **Never claim absence or completeness from an index alone.** "No callers" and "nothing in the
  vault" are both claims that need a grep cross-check, and then they are reported as search
  results, never as facts.
- **An index's silence has structural causes.** Macro-generated symbols, serialisation tables
  and the like are invisible to a symbol index; the feed and the private folders are invisible
  to the vault index by design. Know what each cannot see.
- **When a code tool answers a where-question, follow with a vault query on that subsystem's
  name.** "The symbol lives in RenderGraph.cpp: what does the brain know about the render graph"
  is one extra query and the most useful routing rule in the whole system.

## 10. Windows notes

- Hooks and scheduled tasks run without the shell's PATH tweaks. Use absolute interpreter
  paths in hook commands.
- Task Scheduler skips, rather than defers, a run while the machine is on battery unless the
  AC-power condition is unticked; and it never catches up a missed run unless "run as soon as
  possible after a scheduled start is missed" is ticked. A nightly job that silently stopped
  for two weeks was this, both times.
- A script run from a hook sees a cp1252 console when redirected; set stdout to UTF-8 inside
  scripts that print notes, or the first em dash kills the output.
- A dual-boot machine can wake with a skewed clock; timestamps in logs then disagree with the
  filesystem by hours. Trust mtimes over log times when they conflict.
- Path case is ignored on Windows and honoured on Linux. The receipt lint checks link casing
  against real directory listings so a vault survives a case-sensitive checkout.

## 11. Standing numbers to expect

| Thing | Order of magnitude |
|---|---|
| hook cost per prompt | ~350 tokens, ~0.5 s |
| index rebuild, a few thousand notes | ~1 s |
| query | milliseconds |
| a session note | 60–100 lines; 15–50k input tokens to write |
| a paper page file | 1–3 KB |
| usage log | ~100 bytes per session |
| the slate check | milliseconds, run on change only |
