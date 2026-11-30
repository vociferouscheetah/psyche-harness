<p align="center"><img src="assets/psyche-192.png" width="96" alt="Psyche Harness"></p>

# Psyche Harness

ψυχή — the Greek word that means both *soul* and *butterfly*.

A local cockpit for terminal AI agents, and a research vault that gets smarter the more you use it.

Psyche runs on your own machine: one Node daemon that owns real terminals (ConPTY), a React app it
serves on `http://127.0.0.1:8899`, and a few small scripts that keep a markdown vault in step with
what your agents do. The **Living Research Kit** in [`living-research-kit/`](living-research-kit/) is
the other half: agent skills that turn research, sessions and papers into a cited, searchable vault
your agents read on every prompt. [`docs/LIVING-RESEARCH.md`](docs/LIVING-RESEARCH.md) explains how
the pieces feed each other.

This is a starting point you build on with your own agent, not a finished product: it ships one
black terminal theme, and a placeholder where your living brain will go.

## What's inside

| Page | What it does |
|---|---|
| **I · Terminals** | Up to four real terminals in a grid. Each pane runs an agent CLI (Claude Code, Antigravity `agy`, Grok, a local model) or a plain shell, chosen per pane by **profile**: provider, model, effort and permission tier. Panes live in the daemon, so closing the browser detaches rather than kills, and reopening reattaches with scrollback. Scanlines on or off from the header. |
| **II · Fleet** | Every agent session on the machine, live or recent, across harnesses: tail any transcript, resume a cold session, dispatch a background agent, or watch two agents' transcripts merged into one conversation. |
| **III · Queue** | Overnight jobs as markdown files in `queue/jobs/`, with presets for a nightly review, a weekly distill and a research fan-out. Disarmed until you arm it ([`queue/ARM.md`](queue/ARM.md)). |
| **IV · Siela** | The living brain: a map of what your vault actually knows. Ships as the reference starter from [`living-research-kit/living-brain`](living-research-kit/living-brain/); you build your own from your notes. |
| **V · Tokens** | Token and cost meters for Claude Code, Antigravity and Grok: usage windows, daily history, per-project and per-model all-time totals including cache reads, priced against published rate cards and labelled as estimates wherever nobody measured them. |
| **VI · Ledger** | The few decisions that need a human: pending rules, disputed notes, unverified inbox drops. Each ruling is an exact-string edit to one vault file, refused unless its receipt can be written first. |

Plus an **away brief** (the header button, which opens by itself after a night away) that
summarises what happened in the vault and the fleet while you were gone.

## Requirements

- Windows 10 or 11. Terminals use ConPTY, and the shell profile and launcher scripts assume Windows.
- Node 22+ and [pnpm](https://pnpm.io).
- Python 3.10+ for the session bridge and the kit's scripts.
- At least one agent CLI on your PATH: `claude` (Claude Code), `agy` (Antigravity), `grok`, or a
  local model served by Ollama.
- A markdown vault. An Obsidian vault works; Obsidian itself is optional.

## Quick start

```sh
pnpm install
pnpm build        # builds the app into app/dist
pnpm start        # the daemon, serving http://127.0.0.1:8899
```

Edit `psyche.config.json` first so the vault and your projects point at real folders. For
development, run `pnpm dev` (the daemon under `--watch`) and `pnpm dev:app` (Vite on
`http://localhost:5177`, proxying `/api` to the daemon).

## Configuration: `psyche.config.json`

| Key | Meaning |
|---|---|
| `vaults` | Your markdown vault. The first entry is the one Psyche reads. Relative paths resolve against the config file; the default `./vault` is gitignored. |
| `projects` | Folders a pane or a dispatched agent may start in. Sessions are attributed to projects by these paths. |
| `profiles` | The pane picker. Each profile is a `harness` (`claude`, `agy`, `grok`, `hermes`, `shell`), a `model`, an optional `effort` and a `tier`. Add your own. |
| `scopes`, `tiers` | Where each permission tier may write: frontier agents write to projects and research, workers to research, local models only to suggestions. Every pane gets `PSYCHE_TIER`; enforce it with your agent's PreToolUse hooks. |
| `serverPort` | `8899` by default. |

## The vault and the Living Research Kit

Start with [`living-research-kit/TUTORIAL.pdf`](living-research-kit/TUTORIAL.pdf), five pages, then
run the kit's `vault-recall` setup against your vault. [`docs/LIVING-RESEARCH.md`](docs/LIVING-RESEARCH.md)
walks through the whole loop: research comes in, distillation turns it into notes with receipts,
the Ledger rules on the few things that need you, recall puts it in front of every prompt, and Siela
draws it.

## Siela: building your living brain

The Siela page shows the living-brain skill's reference starter: twenty-four invented nodes. To draw
your own vault, give your agent [`living-research-kit/living-brain/SKILL.md`](living-research-kit/living-brain/SKILL.md).
It asks four questions (a name, two colours, where your markdown is and what to exclude, what you
are working on), extracts topics from your notes with `references/extract.py`, and builds the
renderer. Point `/api/siela/starter` in `server/src/index.js` at what it builds, or replace
`app/src/pages/Siela.tsx`.

## Security

The daemon hands out shells, so it answers this machine only. A connection from another machine is
dropped on accept, and a request whose `Host` or `Origin` is not a loopback name gets a 403, which
blocks DNS rebinding and cross-site WebSockets. Do not expose port 8899. If you ever want remote
access, put real authentication in front of it.

## Tests

`pnpm test` runs every gate and builds the app. Each gate is a plain Node script, runnable alone as
`node server/test-<name>.js` (converse, pty, terminals, tokens, queue, ledger, anamnesis), plus
`node app/test-sgrclamp.mjs` for the terminal colour clamp. Gates run
against fixture vaults on their own ports; they never touch your vault or the daemon on 8899. The
terminals gate also reads your newest Claude Code transcript, read-only, and skips those checks
when there is none.
`PSYCHE_TEST_LIVE=1` adds the tokens gate's live report, which reads the real meters and tools
on your machine (it calls the usage meter with your credential and writes your ledgers to `.psyche/`).

## Running it in the background (Windows, optional)

- `launcher/psyche-daemon.vbs` starts the keeper (`psyche-daemon.ps1`) hidden. The keeper restarts
  the daemon if it dies and rebuilds a stale `app/dist` first. Register it as a logon task named
  `Psyche-Daemon`.
- `launcher/psyche-launch.ps1` opens the app window. `launcher/psyche-stop.ps1` stops the keeper and
  the daemon; every live pane dies with the daemon.
- `bridge/bridge.py` mirrors Claude Code sessions into `Wiki/sessions/live/` in your vault, which is
  what Fleet and the away brief read. Run it every minute (a scheduled task named `Psyche-Bridge`).

## Troubleshooting

- **Panes say the pty is unavailable.** `node-pty` needs its native binding. pnpm only runs the
  build scripts listed under `allowBuilds` in `pnpm-workspace.yaml` (`node-pty` and `esbuild` are);
  if it still failed, run `pnpm rebuild node-pty`.
- **The app says "reconnecting" and stays that way.** Read `server/psyche-crash.log` first.

## License

[MIT](LICENSE). The third-party skills bundled in `living-research-kit/vault-recall/skills/` keep their
own MIT licenses, and the kit's vendored evidence checker carries its own notice.
