# Berry desktop shell

A THIN Electron capability host for the one web glass
(research/glass-market.md): it renders the same bundle the hosted web
serves and adds capabilities the web cannot host — never UI. The
standing law is the Expensify grave: a desktop that merely duplicates
the web dies, so everything desktop-specific crosses exactly one
seam, the typed `window.berryShell` face (`clients/packages/shell-api/shell-api.ts`).

## Run (dev)

```sh
npm run dev          # terminal 1: machine + app dev server (BERRY_ATTACH_HOST=on adds the attach host)
npm run desktop      # terminal 2: this shell, pointed at both
```

Configuration (docs/OVERVIEW.md): `--machine=<url>` / `BERRY_URL` /
`config.json` (`{"machine": "..."}`) in the shell's userData dir
("Berry"); `--app-url=` / `BERRY_APP_URL` for the dev renderer. The
launchers are node scripts — the same commands work on Windows
(cmd/powershell), macOS and Linux.

**Windows 11 against a WSL dev backend** (the model-2 rehearsal):
keep `npm run dev` running in WSL; on Windows clone the repo
separately (node_modules are platform-native), then
`cd clients\desktop && npm install && npm run dev` — WSL2's localhost
forwarding makes the default addresses reach the WSL machine. Full
walkthrough: docs/OVERVIEW.md §5.

## Package

```sh
npm --prefix clients/desktop run dist   # exports the web bundle and builds installers
```

Targets: Windows NSIS, macOS dmg/zip (hardened runtime; notarization
via the standard `APPLE_*` env), Linux AppImage/deb. Unsigned local
builds work; wire signing secrets in CI when certificates exist.

## What the shell gives

- The security canon whole: sandbox + contextIsolation, no
  nodeIntegration, one preload exposing only the typed capability
  face, permissions denied by default (attach partition included),
  window.open denied (external links go to the OS browser),
  navigation fenced, every ipc ask validated as the app window's own.
- The bundle served over `berry://` (SPA-routing-safe custom
  protocol; traversal unrepresentable — witnessed).
- **In-dock attach panes**: the shell is an attach HOST on the
  machine's `/attach/<host>` wire. For each attach view the product
  renders, a WebContentsView composites over the pane's rectangle
  (persistent `attach` partition — one-time logins survive restarts)
  and the driver reaches it through a per-pane CDP facade over
  `webContents.debugger`: browser-level protocol terminated for
  exactly ONE pane — the glass itself is never drivable. The user's
  hand is sensed at the shell (keyboard + focus) and stated to the
  machine as focus heartbeats; the "agent is driving" holder rides
  back to the pane's title bar.
- The shell announces itself to the machine (`POST /announce`,
  re-stated on an interval) with honest capabilities.

Witnessed end to end: a driver's protocol crosses the machine relay
into the shell's real pane and the page answers (Browser.getVersion →
minted session → Page.navigate → Runtime.evaluate).
