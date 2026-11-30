# VI · THE LEDGER — wiring

Self-contained module, five files:

| File | What |
|---|---|
| `app/src/pages/Ledger.tsx` | the page |
| `app/src/ledger.css` | its sheet — **imported by `Ledger.tsx` itself**, so `main.tsx` needs no edit |
| `server/src/routes/ledger.js` | the four routes |
| `server/test-ledger.js` | the gate (`pnpm test:ledger`) |
| `app/src/pages/ledger/WIRING.md` | this file |

---

## 1. `server/src/index.js` — four routes

The import, beside the other route imports:

```js
import { getPending, postAct, getInstruments, getLedgerCount } from './routes/ledger.js';
```

And the mount:

```js
// The Ledger: everything awaiting a human decision, and the only route that
// edits an existing vault file — exact-string edits from an allowlist, each
// refused unless its receipt can be written first.
app.get('/api/ledger/pending', getPending);
app.get('/api/ledger/instruments', getInstruments);
app.get('/api/ledger/count', getLedgerCount);
app.post('/api/ledger/act', postAct);
```

`express.json()` is already mounted at the top of the file — `postAct` needs it and
nothing more.

## 2. `app/src/App.tsx` — one import, one route

```js
import Ledger from './pages/Ledger';
```

```jsx
<Route path="/ledger" element={<Ledger />} />
```

Place it after the `/tokens` route. The page takes no props.

## 3. `app/src/nav.ts` — the VI row

In the **SELF** group (`numeral: 'II'`), after Tokens:

```js
// VI · LEDGER — the human-decision instrument, and the only page that edits
// an existing vault file; every write is one of your keystrokes.
{ numeral: 'VI', label: 'Ledger', path: '/ledger' },
```

## 4. `server/package.json` — the gate script

```json
"test:ledger": "node test-ledger.js"
```

## 5. `app/src/main.tsx` — nothing required

`Ledger.tsx` does `import '../ledger.css'` itself, so the page is self-contained.
If you prefer every sheet listed in `main.tsx` for consistency with the others,
add `import './ledger.css';` after `./queue.css` **and** delete the import at the top
of `Ledger.tsx` — do not do one without the other.

---

## What the server actually does

### `GET /api/ledger/pending`

```
counts   { doctrine, wiki, inbox, total }
doctrine { items[{file, entry, line, decision, why, receipts, obsidian}], totals }
wiki     { items[{file, title, folder, provenance, updated}], total, verified, excluded }
inbox    { items[{file, name, title, heading, provenance, mtime, ageMs, bytes}] }
log      { present, count, recent[] }
```

Two exclusions, both **reported in the payload rather than applied silently**:

- **`Wiki/sessions/live/*` and anything with `kind: session-record`.** That is the
  bridge's own state — door 2 of the write contract. It is rewritten on every poll,
  so a verification stamped on one would be gone by the next tick. On a working
  vault that is 89 of 110 unverified files; leaving them in would bury the 21 notes
  the queue exists for.
- **Notes carrying no `verified:` key at all.** They are *unstamped*, not
  unverified, and the verify transformation has nothing to splice in them. Queueing
  one would put a card in front of you whose keystroke is guaranteed to refuse.

Both counts ride in `wiki.excluded` and the page prints them in the rail.

### `POST /api/ledger/act`

```
{ kind: 'doctrine'|'wiki'|'inbox', file, entry?, action, dryRun? }
```

| kind | action | writes |
|---|---|---|
| doctrine | `adopt` | `**Status:** adopted-pending` → `**Status:** adopted (YYYY-MM-DD)` |
| doctrine | `strike` | → `**Status:** struck (YYYY-MM-DD)` |
| wiki | `verify` | frontmatter `verified: false` → `verified: true` |
| inbox | `dismiss` | move the file to `.trash/` |

`statusLine()` in `ledger.js` is the one place that decides the doctrine stamp; the
date is the ISO date of the action.

Guards, all gated:

1. **Allowlist** — first path segment must be `Doctrine`, `Wiki` or `+Inbox`; no
   `..`, no absolute or UNC path, `.md` only, the basenames in `PROTECTED_NAMES`
   refused, and the resolved path must still be under the vault root. `Raw/` is
   unreachable because it is not on the list, not because it is checked for. A kind
   may only act on its own door — a `wiki verify` aimed at `Doctrine/` is refused.
2. **Exact-string surgery** — the edit locates exactly ONE occurrence in a scoped
   region and splices it by byte offset. Zero or two is a refusal, never a guess.
   The doctrine search is scoped to the one entry **and skips fenced code**: an
   entry that quotes the status line inside a ```` ```md ```` example is not
   carrying a second decision. The wiki search is scoped to the frontmatter, so the
   same string in the body is untouchable.
3. **Dry run** — `dryRun: true` returns the diff and writes nothing. There is no
   path that mutates without first being able to produce that diff.
4. **Logged or not done** — `99-Meta/logs/ledger.log` is created and proved
   writable *before* the mutation; if it is not writable the action is refused. One
   TSV line per applied action: `ISO timestamp · action · file · entry · detail`.
   Tabs and newlines in an entry heading are stripped, so a heading cannot forge a
   log line. **Dry runs and refusals write nothing** — the log is a record of
   changes, not of intentions.

`defer` is not a server action. Deferring is a client-side decision to look at
something later and it must not cost a write.

### `GET /api/ledger/instruments`

Ten counters, each carrying the `source` artifact it was read from:
doctrine decided/pending, wiki verified/unverified, inbox, ingests logged
(`Wiki/log.md` `## [date] type |` headings), live sessions, last harvest
(`99-Meta/logs/harvest.log`), autocommit, ledger actions.

**When an artifact such as `autocommit.log` does not exist**, its counter reports
`present: false` / `v: null` / "no such artifact" rather than a zero — a zero and an
absence are different readings. No counter introduces tracking; every one is derived.

---

## The page

`.page--fill`, so the docket scrolls inside itself and the counters strip stays put.
The `VI` numeral and the title come through the shared `<SectionHead>`; eyebrow
**"The ledger — decided by the human"** on the docket's panel head.

- **The docket is spines, not cards.** One is open — the cursor — and the rest are
  one line each. `--edge-lit` is on that one item and nowhere else on the page.
- **The diff well is the signature.** A destructive keystroke does not act: it asks
  the server for a dry run and opens a well under the decision showing the literal
  line about to change, `-` struck through in `--phos-ghost`, `+` in
  `--phos-core`, with the file and line number. `Enter` is the only thing that
  writes. The write contract stops being a policy and becomes something you read.
- **Keys:** `j`/`k` (or arrows) move · `a` adopt · `s` strike · `v` verify ·
  `d` dismiss · `x` defer · `Enter` confirm · `Esc` cancel · `r` re-read. While a
  write is armed the handler swallows everything except Enter and Esc, and the
  60-second poll is suspended — the list must not move under a confirm.
- **Cormorant appears exactly once**, in the section head. An entry heading is data
  and wears Plex Mono: the display face has a 28px floor, and a docket of 28px
  serif rows is not an instrument.
- The rail carries the key legend with **what each key writes**, the last five
  receipts, and the two exclusions.

---

## Verification

```
node server/test-ledger.js                              88 passed, 0 failed
app: tsc -p tsconfig.app.json --noEmit                   clean
real vault: every Doctrine/*.md byte-identical (size + mtime) across the gate
```

The gate builds its own fixture vault in an OS temp directory via
`PSYCHE_LEDGER_VAULT` and every write in it goes there. It also stats the
configured vault's `Doctrine/`, and asserts at the end that the vault did not change.
