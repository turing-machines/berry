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

`adapters/browser/` owns one persistent Playwright context, its protocol connection
and selected tools. Chromium starts on the first browser action. Desktop and the
server host use headless Chromium with an interactive browser dock in the shared
client. Both use the same adapter, with Chromium's process sandbox enabled.
Browser profile data stays beside machine state, outside the workspace and
distribution. Chromium owns cookies and storage; they are not copied into History.

## Shared browser dock

The right-hand dock displays the same pages that MCP tools operate. Its toolbar
provides an address, back, forward, reload and tabs. Browser tool activity opens
the dock; the Browser button opens or hides it manually. Narrow windows show the
pane over the chat. Hiding it, switching to settings or disconnecting the client
stops observation without closing the pages. Quit closes the owned browser.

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
deferred. Web and desktop use the same dock and browser resource API.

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
- Application shutdown closes the owned context. Restart never replays browser
  actions. Persisted site sessions survive; live page state and references do not.

Agent instructions require current page evidence and treat page text as external
data. The model chooses browser calls; no browser flow is installed in Control.

## Delivery and acceptance

Desktop packaging includes the matching Chromium distribution installed by the
official Playwright installer. Browser binaries, profile and machine history are
separate. Development installs Chromium with `npm run browser:install`.

Acceptance must exercise the real browser against a local page: navigation,
snapshots, form interaction, screenshot content, cancellation, profile persistence
and reopening after manual close. A separate model-driven check must demonstrate
tool use and visual observation. Windows acceptance runs the installed native
backend and browser. Other OS packages remain unverified until tested there.

Development verification: `npm run check` passed 229 tests. The real Chromium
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
Artifacts: `/tmp/berry-browser-ui-DjtnXp/`. Existing chat UI acceptance also passed
at `/tmp/berry-client-ui-vKypt9/`.

Installed Windows acceptance passed with the real default model and packaged
native backend. The model identified the tallest bar from a screenshot and saved
`Cedar: blue` exactly once. One click failed; the model took a fresh snapshot and
continued. A person then typed `Human edit` through the dock; the model read that
exact value through `browser_snapshot`. Tab switching, hiding the dock, hiding
chat and shutdown were verified. Chromium ran from the packaged distribution
without a separate visible browser window. Report and captures:
`%LOCALAPPDATA%\Temp\berry-browser-desktop-JuO7cB\`.

All 12,482 installed distribution files matched the full Windows build by SHA-256;
no extra distribution files were found. The final delivery used the same
`deployDesktop` implementation under native Windows Node. These bounded scenarios
do not establish coverage of arbitrary websites or the deferred input features.
