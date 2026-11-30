# WIRING — ANAMNESIS, the away brief

The re-entry brief: an overlay that reports what happened in the vault and the
fleet while you were away, and where to pick up.

| File | What |
|---|---|
| `app/src/components/Anamnesis.tsx` | the overlay, the header affordance, the away tracking |
| `app/src/components/anamnesis.css` | its sheet — imported by the component itself |
| `server/src/routes/anamnesis.js` | `GET /api/anamnesis` |
| `server/test-anamnesis.js` | the gate |
| `app/src/components/anamnesis/WIRING.md` | this file |

`main.tsx` has no entry for it: `Anamnesis.tsx` imports its own stylesheet.
`nav.ts` has no entry either: this is not a route, it is an overlay.

---

## 1. Server — `server/src/index.js`

```js
import { getAnamnesis } from './routes/anamnesis.js';
```

mounted beside the other vault readouts, after `/api/queue`:

```js
// The re-entry brief: what happened while you were away, read from the vault.
app.get('/api/anamnesis', getAnamnesis);
```

The route reads the away window out of the vault the bridge already wrote:
sessions, +Inbox arrivals, pending judgment, per-project resumption, queue
receipts, vault deltas. READ-ONLY by construction — neither the module nor the
`server/src/vault.js` frontmatter reader it imports binds a write primitive, and
`99-Meta/` is never walked. The vault is the first entry of
`vaults` in `psyche.config.json`.

No middleware, no config key, no new dependency. It honours `PSYCHE_CONFIG` and
`PSYCHE_QUEUE_DIR` exactly as `routes/queue.js` does.

---

## 2. App — two mounts in `app/src/App.tsx`

**The import:**

```tsx
import Anamnesis, { AnamnesisAffordance } from './components/Anamnesis';
```

**a. The overlay.** Inside the `<div className={shellClass}>`, as the LAST child
— after `<footer className="status">`. It renders `null` until it opens, so its
position only decides paint order, and it must paint above the shell.

```tsx
        </footer>

        <Anamnesis armed={!booting} />
      </div>
```

`armed` gates the *automatic* appearance only. It is `true` once the boot
sequence has finished, so the brief never draws underneath the boot screen.

**b. The affordance — the header.** `App.tsx`'s header right-hand cluster is
`header__stat` (the server pip), the affordance, then the Scanlines button, so
the header reads *state · time-away · display-toggle* left to right:

```tsx
          <span className="header__stat">
            <span className={err ? 'pip pip--warn' : 'pip'} />
            <span>{err ? 'server unreachable' : `server :${health?.port ?? '----'}`}</span>
          </span>
          <AnamnesisAffordance />
          <button
            className="btn"
            aria-pressed={scanlines}
```

It is a `.btn`, so it needs no layout change and inherits the header's spacing.

The two mounts do **not** need props threaded between them. They talk over one
`window` CustomEvent (`psyche:anamnesis-open`) declared inside the component, so
`App.tsx` gains no state, no context and no handler.

---

## 3. What the deep links expect

The brief links out of itself. No destination page reads these query strings
yet, so every link lands on the correct page without preselecting anything.
Nothing breaks, and nothing is silently wrong.

| From | Navigates to | What the page should read |
|---|---|---|
| a session row | `/fleet?tail=<sessionId>` | **Fleet:** open `TailDrawer` for that session id on mount |
| an +Inbox arrival | `/ledger?item=<filename>` | **Ledger:** scroll to / select that inbox item |
| a queue run | `/queue` | — |
| a project card | `/terminals?project=<name>&cwd=<path>` | **Terminals:** preselect that project in the spawn control |

`project` is the project's name from `psyche.config.json` — the same strings
`/api/health` hands the app — and it is present only when the session's `cwd`
matched a configured project. `cwd` is always the raw path. Read whichever you
prefer; both are there.

---

## 4. Behaviour

**When it appears by itself.** After boot, once per page load, only when the
away window exceeds **18 hours** (`AWAY_THRESHOLD_MS`, exported). Below that it
never interrupts — but the header affordance opens it at any time, which is the
point: it should be something you can ask for.

**Away tracking.** `localStorage['psyche.anamnesis.lastSeen']`, an ISO stamp
written every 30s while the app is open, plus on `visibilitychange` and
`pagehide`. The *arrival* reading is latched at module scope on first import,
before the first heartbeat — otherwise the heartbeat overwrites the value the
brief is about, and StrictMode's double-mount does exactly that in dev.

**How it leaves.** Any click, and any key **except** `Tab`, `Enter`, `Space`,
the arrows, `Home`/`End`, `PageUp`/`PageDown` and the bare modifiers. That is a
deliberate reading of "any key or click dismisses": the excluded keys are the
ones that *operate* it, and a brief whose deep links cannot be reached by
keyboard is dismissible without being usable. `Escape` dismisses. Dragging a
text selection does not.

It never traps focus, never asks a question, and has no confirm step.

**Empty is a legitimate answer.** Every section renders its own empty state.
While the queue is disarmed, its receipts list is empty and says so in words
rather than showing a blank panel.

---

## 5. Design rules

The sheet declares **no raw hex** — every colour is a token from `theme.css`,
and translucency is `color-mix()` over a token, so the overlay re-tints if the
hue ever moves. No `color:` resolves to `--accent-fill`.

**The signature is the away rail** — one lit hairline from `NOW` at the top to
the moment you left at the bottom, every session, drop, run and commit ticked
onto it in order. The component is a report about an interval, so the interval
is the structure. `--edge-lit` appears on exactly one card, "Where you left
off", because that is the only one whose subject is happening now.

**The adjacency rule.** Gold and `--phos-*` text may share a line only when both
clear 24px and sit 14px apart, so:

- the card head is **two tiers** — gold eyebrow alone on row one, the title and
  its meta on row two;
- the per-project session count is `--phos-dim`, not gold, because the project
  name beside it is `--phos-text` at label size;
- the stream ticks are **one hue in four weights**, not four colours — kind is
  already named in words beside every tick, so colour-coding it would be
  decoration *and* would put a gold mark two rows from an accent one.

Gold appears only where it can be alone: the away span (28px Cormorant numerals
on a row of their own), the pending counts (`.metric__v--gold` stacked over a
`--phos-faint` label — theme.css's own pairing), and the eyebrows.

Cormorant appears in two places: "While you were away" at `--size-display-xl`
and the away-span numerals at `--size-display-md` (28px, its floor). Card titles
are mono: there is only room for one display heading on a screen this dense, and
the masthead owns it.

---

## 6. Test

```
node server/test-anamnesis.js      # also run by `pnpm test` as test:anamnesis
```

The gate builds a fixture vault in the OS temp directory and points the module
at it with `PSYCHE_CONFIG`. It asserts the window arithmetic (including clock
skew and the 30-day clamp), the admission boundary at `since` (inclusive), the
empty-window shape, per-project extraction, the
`99-Meta/`+`Raw/` never-walk boundary using planted traps, that the module and
`vault.js` bind **only** read primitives, and that the fixture vault is
byte-for-byte unchanged after the run.

---

## 7. On the Ledger, and why the pending counts are re-derived

The brief prints a pending count and then offers a button to the Ledger. If the
two read the same markdown and print different numbers, the brief is wrong at
the exact moment it asks you to go act.

They are **not** imported from `routes/ledger.js`, because that module binds
write primitives — it performs the two mediated transformations and the
`.trash` moves. Importing it would put those in this route's module graph and
make the gate's *"binds only read primitives"* assertion untrue. The two share
only the frontmatter reader in `server/src/vault.js`, which binds none; the
counting is done twice, and the gate compares the answers (§9 of
`test-anamnesis.js`, which skips if the Ledger is absent).

Two details keep the counts equal:

1. Only `Wiki/sessions/live/` is skipped, not all of `Wiki/sessions/`. The
   Ledger counts `Wiki/sessions/session-index.md` — one curated file, not churn
   — while `live/` holds the notes the bridge rewrites every minute.
2. Inbox *arrivals* report every file that landed in the window (hiding one
   would be a lie about the folder), but inbox *pending* is markdown only,
   because that is what the Ledger counts and what you can act on.

If the Ledger's semantics change, §9 fails and you know at once rather than from
a screenshot.
