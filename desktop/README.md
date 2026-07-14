# Berry — the desktop shell

The machine in a window. The shell is DELIBERATELY thin: on first run
it unpacks its payload (the machine's source, production node_modules,
a prebuilt web window, a standalone Node runtime) into the platform's
data dir and hands the wheel to the same installer everything else uses
(`src/cmd/install.ts`). The backend lands as OS services — systemd user
units / LaunchAgents / scheduled tasks — and lives with or without the
window: closing Berry stops nothing.

```
first run:  [Berry window: paste API key or skip]
                └─> unpack payload → cmd/install.ts install --defaults
                    (docker found: real embedder + postgres + accounts;
                     docker absent: the lite machine — still works)
next runs:  health-check → open the window
app update: payload VERSION differs → one click re-installs; the
            archive and the operator's env file always survive
```

## Building installers

CI builds all three on a tag or by hand (`berry-desktop` workflow):
dmg (macOS), AppImage + deb (Linux), NSIS exe (Windows). Locally:

```bash
node scripts/desktop-payload.mjs      # assemble payload for THIS os
cd desktop && npm install
npx electron-builder --publish never  # installers land in desktop/dist
```

Cross-payloads: `--platform=win32|darwin|linux` picks the bundled Node
runtime; the machine's source and node_modules are pure JS/wasm and
identical everywhere.

## Windows notes (v1)

- Services are per-user **scheduled tasks** (S4U: no console windows,
  restart-on-failure, logon trigger) — no admin, no service wrapper.
  Logs land in `%LOCALAPPDATA%\ratchet\logs\<service>.log`.
- The host computer executor is POSIX (`#!` dispatch) — on Windows the
  installer offers the docker jail (Docker Desktop) or `COMPUTER=off`,
  chosen automatically by docker's presence.
- The build is unsigned for now: SmartScreen will ask for "Run anyway";
  macOS wants right-click → Open. Signing is a release-process step.

## What the shell itself does (all of it)

`main.js`: layout paths (mirrors `cmd/platform.ts`), payload sync,
installer spawn with output streamed into the setup window, health
check, the app window with the token handed over via preload
(localStorage — only when absent, a hand-typed value always wins), a
Machine menu (restart / logs / env file / uninstall). `setup.html`: one
key field and the installer's own lines. Nothing else — the wizard, the
probes, the services and every decision live in the installer, tested
where the installer is tested.
