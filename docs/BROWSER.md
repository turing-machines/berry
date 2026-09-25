# Browser

The browser is a host resource exposed through ordinary Tools. Control does not
know pages, selectors, tabs, Chromium or MCP. The assistant declares browser
tools in its composition, alongside files and commands.

## Reference and implementation boundary

The protected legacy's `world/browser.ts`, `adapters/browser/` and
`clients/app/src/browser-pane.tsx` establish useful behavior: people and models
operate the same pages, hiding chat does not destroy those pages, and a browser
profile preserves site sessions. Its custom CDP relay, profile leases and embedded
view transport are not dependencies of this implementation.

Microsoft's [Playwright MCP](https://github.com/microsoft/playwright-mcp) supplies
"structured accessibility snapshots" and tools named `browser_navigate`,
`browser_snapshot`, `browser_click`, `browser_type` and `browser_tabs`. Its
programmatic `createConnection` API is connected using the official
[MCP SDK](https://ts.sdk.modelcontextprotocol.io/) and in-memory transport.
Tool definitions come from the installed server, not a second handwritten catalog.
Only supported schema annotations are removed; unknown validation keywords fail
installation instead of silently weakening the contract.

`adapters/browser/` owns a Playwright context connection and selected tools.
The server host launches persistent Chromium on the first browser action.
Desktop connects to guest pages owned by Electron. Both use the same MCP tools.
Browser profile data stays outside the workspace and distribution. Chromium owns
cookies and storage; they are not copied into History. Desktop uses a dedicated
Electron session at `<userData>/browser`; the previous headless profile is retained
on disk but is not imported into this session.

## Shared browser dock

The right-hand dock displays the same pages that MCP tools operate. Its toolbar
provides an address, back, forward, reload and tabs. Browser tool activity opens
the dock; the Browser button opens or hides it manually. Narrow windows show the
pane over the chat. Hiding it, switching to settings or disconnecting the client
stops observation without closing the pages. Quit closes the owned browser.

### Desktop: embedded pages

The desktop dock embeds a real browser. Electron calls this a `WebContentsView`,
"A View that displays a WebContents". Native rendering, focus, selection,
clipboard, scrolling and keyboard input belong to the guest. There is no frame
stream or synthetic pointer/keyboard transport on this path.
[WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view).

`clients/desktop/browser.mjs` owns the guest views and their persistent session.
The shared renderer supplies dock bounds through a narrow, sender-checked preload
method. Unmounting or hiding the dock hides its views without destroying pages.
Tab selection uses the same MCP operation for humans and models.

The backend uses Playwright `connectOverCDP` with `noDefaults: true` so that the
desktop owns viewport geometry. Electron's `webContents.debugger` is documented
as "An alternate transport for Chrome's remote debugging protocol". A bounded
loopback WebSocket endpoint translates browser-level target lifecycle into guest
creation/closure and forwards page commands through that API. It exposes only
these guests, never the privileged application renderer or Electron process.
The endpoint has an ephemeral secret path, rejects browser origins and accepts
one driver. Its address travels to the backend over private parent IPC.
The connection is established at backend startup without creating a page. If
only the backend restarts, it reattaches to the retained guests; CDP references
are rebuilt and actions are not replayed. The desktop uses the maintained `ws`
library for WebSocket framing and bounds, rather than implementing that protocol.
[Debugger](https://www.electronjs.org/docs/latest/api/debugger),
[connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp).

Guests have sandboxing and context isolation enabled, no Node integration and no
preload. They use a separate session from the application. Popups navigate the
current guest; no independent browser window is spawned. The first implementation
denies permission requests and external protocols. Native context menus support
editing and copying. Model calls and toolbar operations remain serialized;
direct human input can intervene in a model task and is not replayed or journaled.
The shell does not claim an exclusive interaction lock over the live browser.

### Remote server: streamed view

Playwright calls the frame API `Screencast`; it "delivers JPEG-encoded frames to
the callback". The adapter uses `page.screencast.start`, `stop`, `page.mouse` and
`page.keyboard`, without a custom CDP relay or an embedded untrusted renderer.
[Screencast](https://playwright.dev/docs/api/class-screencast#screencast-start),
[Mouse](https://playwright.dev/docs/api/class-mouse),
[Keyboard](https://playwright.dev/docs/api/class-keyboard).
The installed SDK exposes the frame rate option used here; the target is 20 fps.
These APIs and installed declarations were checked on 2026-09-25.

`BrowserView` owns page identities, selected-page observations and screencast
lifetime. The Browser owner serializes human actions and model calls. Tab
selection uses the same MCP operation for humans and models. Closing a selected
tab selects the adjacent survivor. A page ID and viewport dimensions accompany
coordinate input; stale tabs and resized frames are rejected. Model work disables
human input while its individual browser call runs. This is not a lock over an
entire multi-call agent task. Rejected or uncertain actions are never retried
automatically, and the client drops later queued input after a failed action.

Frame delivery uses an optional host resource on the authenticated machine server;
Control, routines and recorded execution ports do not acquire browser semantics.
Each subscriber retains at most the latest state and frame, at most four viewers
can subscribe, and frames are capped before encoding. Hiding the last view stops
capture. Page pixels and human pointer/keyboard events are not added to the
execution journal. Accepted human actions have their own 30-second bound;
disconnecting an observer does not cancel them. MCP tool calls retain the ordinary
recorded call and cancellation rules.

The first view supports clicking, wheel scrolling, text insertion including
paste, and keyboard navigation/shortcuts. It does not implement drag gestures,
hover, browser-to-client clipboard copying, audio playback or OS browser dialogs.
Native mobile has a basic touch/text surface; mobile runtime acceptance remains
deferred. The toolbar is shared, while desktop uses the embedded surface above.
An embedded resource does not emit frames or accept synthetic coordinate input.

## Execution and lifetime

- Calls use existing machine identity, admission, recording, cancellation and
  unknown-outcome rules. There is no browser-specific retry loop.
- One browser operation runs at a time. A competing call is rejected before it
  acts. Each operation has a finite timeout. Cancellation closes the active
  context and waits for its shutdown; the next explicit call can launch again.
  Closing cannot undo a form submission or another remote action.
- Page snapshots, text and screenshot image parts are returned as normal content.
  Results are bounded. Truncated observations say so explicitly and never imply
  that an earlier action should be repeated.
- The first tool set supports navigation, observation, clicks, typing, selection,
  keys, tabs, dialogs and screenshots. Arbitrary browser-side Node code, dynamic
  tools registered by a page, file upload and installation are not exposed.
- MCP file roots and generated artifacts point to the configured workspace.
  These are accidental-access guardrails, not a sandbox for hostile pages.
- Full application shutdown closes the owned context. Restart never replays
  browser actions. Persisted site sessions survive; live pages do not. A backend
  restart while the desktop stays open instead reconnects to its live guests.

Agent instructions require current page evidence and treat page text as external
data. The model chooses browser calls; no browser flow is installed in Control.

## Delivery and acceptance

Desktop uses Electron's Chromium and does not package a second browser binary.
The server host installs Chromium with `npm run browser:install`. Browser profile
and machine history remain separate from either distribution.

Acceptance must exercise the real browser against a local page: navigation,
snapshots, form interaction, screenshot content, cancellation, profile persistence
and reopening after manual close. A separate model-driven check must demonstrate
tool use and visual observation. Windows acceptance runs the installed native
backend and browser. Other OS packages remain unverified until tested there.

Development verification: `npm run check` passed 229 tests. The server Chromium
witness in `tests/browser.test.ts` covers snapshots, form submission, image bytes,
tabs, cancellation of a hanging navigation, busy admission, persistent cookies,
close/reopen and rejected file navigation. The view witness verifies human text
through MCP snapshots, shared tab selection even after refused navigation,
stale-tab rejection, frame bytes and exactly one click per delivered DOM event.
The click witness was observed failing with two clicks before the correction.
Server tests cover resource authentication, origin checks, disconnection and
absence of automatic action replay or history writes.

`npm run test:browser:ui` passed against real Chromium: keyboard text including
Unicode, one form submission, streamed pixels, tabs, hide/reopen and narrow layout.
Artifacts: `/tmp/berry-browser-ui-Wwomnu/`. Existing chat UI acceptance also passed
at `/tmp/berry-client-ui-vKypt9/`.

Installed Windows acceptance passed with `clients/app/scripts/browser-live.mjs`
against the complete desktop distribution. The real model identified the blue
bar from a screenshot, saved `Cedar: blue` exactly once, then read `Human edit`
inserted through native guest input. The test verified an actual WebContentsView,
absence of the image surface, guest isolation, shared tabs, narrow-window bounds,
hide/show and shutdown. After forcibly stopping the backend, restarting it
reattached to the same webContents ID and retained the input value; new tab
operations also worked. The test first exposed missing context metadata and
missing restored tab titles, and passed after those corrections.

Report and native window capture:
`%LOCALAPPDATA%\Temp\berry-browser-desktop-waAfnk\`.
The native window capture includes the guest; a renderer-only screenshot cannot
establish that a native child view is visible. These bounded scenarios do not
establish compatibility with arbitrary websites. macOS and Linux runtime checks
remain unverified.

All 12,170 installed Windows distribution files matched the full build by
SHA-256, with no extra distribution files. The ordinary user profile passed
dock opening and editable-composer checks; its draft was restored and no message
was sent. Delivery used the repository's full `deployDesktop` implementation
under native Windows Node.
