# attach-host

Client software (runs beside YOUR browser, never on the model's
workspace) that makes your everyday browser hostable on the machine's
attach road (§12.8, docs/DISPLAY.md): the model's driving tool
reaches — through the machine's byte relay — the browser you are
looking at, natively rendered, full functionality, your sessions.
The machine's focus/guard gates every admitted mutation; everything
you do in the browser stays native and never lands on the record.

## Run

STRICTLY OPT-IN: `BERRY_ATTACH_HOST=on npm run dev` starts this
bridge; by default it does not run and its offer does not exist. An
auto-started bridge once stood in ANNOUNCEMENTS beside the desktop
shell's offer — the model lawfully copied `external-browser` and a
native WSL Chromium opened outside the desktop the user was looking
at. It announces its OWN offer (default
`external-browser`; generic recipe `external-app`; override with
`--offer`) and hosts exactly the views RESERVED to that offer — never
a racer: a view the model reserved to the desktop shell's offer is
the desktop's in any scheduling order, and the machine refuses this
bridge at the wire if it knocks anyway. Ask the model to drive a
browser in an external window — it spawns the MCP gateway with a CDP
backend and `view: { transport: "attach", offer: "external-browser" }`
(the machine provisions the relay and reserves the view), the bridge
sees the reserved view appear, LAUNCHES a headed browser on demand
(PATH, the Playwright shelf, or `BERRY_ATTACH_BROWSER`; dedicated
profile `~/.berry-attach-profile`; port read back via
DevToolsActivePort) and connects it. Closing the window is fine — the
next view relaunches it. The announcement it posts carries the offer
structurally, so the model copies the name instead of inferring
hosting ability from prose.

Standalone, or bridging YOUR OWN already-running browser instead of a
launched one:

```sh
google-chrome --remote-debugging-port=9222   # your profile, your logins
node clients/attach-host/main.mjs --machine http://127.0.0.1:4400 --cdp http://127.0.0.1:9222
```

Flags: `--machine`, `--offer <name>` (the announced offer views are
reserved to), `--cdp` (disables launching), `--head main`,
`--profile <dir>`, `--client attach-host` (the announcement name),
`--launch "<cmd>"` (generic bridge: the on-demand launch recipe) and
`--wire-file <path>` (the file the launched app writes its wire
address into).

WSL note: a Windows-side Chrome binds CDP to Windows localhost — from
WSL2 use mirrored networking (Windows 11) or pass the Windows host
address via `--cdp`; the bridge itself may equally run on the Windows
side with `--machine` pointing at the WSL address.

## What it grants

The attach road is the industry's weakest-isolation mode by design
(the application runs in your world). Prefer the dedicated profile,
watch the focus log lines (`focus holder = model` while the agent
drives), and stop the bridge to sever every hosted view at once.

## Any application (the recipe seam)

The pump, the tenancy and the wake are protocol-agnostic; what varies
per application is only how to reach its wire — and that is DATA:

```
# operator-managed app: just connect its wire
node clients/attach-host/main.mjs --wire tcp://127.0.0.1:6666

# launch on demand: the recipe writes its wire address into the file
node clients/attach-host/main.mjs --launch "sh -c 'nvim --headless --listen /tmp/nvim.sock & echo unix:/tmp/nvim.sock > /tmp/nvim.wire'" \
  --wire-file /tmp/nvim.wire
```

Wire schemes: `ws(s)://`, `tcp://host:port`, `unix:/path`. The model's
driver on the other side speaks the application's own protocol — the
bridge never learns which.
