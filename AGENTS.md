# Working on Psyche Harness

One Node daemon on `:8899` (`server/`: the routes and the ConPTY terminal registry) serving a React
app (`app/`, built to `app/dist`), plus a Python bridge (`bridge/`) that writes session notes into the
vault once a minute. `README.md` is the map; `docs/LIVING-RESEARCH.md` explains the vault loop;
`living-research-kit/` holds the agent skills the vault is built with.

## Running and deploying

- `pnpm install`, `pnpm build`, `pnpm start`. Development: `pnpm dev` (daemon) + `pnpm dev:app` (Vite, 5177).
- An `app/` change: `pnpm build`, then reload the window. The daemon serves `app/dist` from disk.
- A `server/` change: restart the daemon. It owns every terminal pane, so a restart ends them all;
  if you are running inside one of its panes (`PSYCHE_PANE` is set), you end yourself too.

## Gates

`pnpm test` runs every gate and builds the app. One gate: `node server/test-<name>.js`. Gates run
on their own ports against fixture vaults they create; never point a gate at a real vault, and never
start a second daemon on 8899.

## Contract

- The daemon answers this machine only (`server/src/index.js`): non-loopback peers are dropped, and
  a non-loopback `Host` or `Origin` gets 403. `/api/pty` hands out shells; never weaken this.
- Psyche writes to the vault through three doors only: drops into `+Inbox/`, the bridge's session
  notes, and the Ledger's edits. No route writes anywhere else in the vault.
- Every colour is a token in `app/src/theme.css`; components never hardcode one. A new theme is a
  new block of tokens.
- Comments say what a thing is and why, in a line or two. History belongs in commit messages.
- When the daemon dies, read `server/psyche-crash.log` first.
