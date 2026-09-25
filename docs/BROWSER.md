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
and selected tools. Chromium starts on the first browser call. Desktop uses a
visible native browser window; server hosts may explicitly select headless mode.
The adapter explicitly enables Chromium's process sandbox.
Both use the same adapter. The first delivery does not embed a browser pane in
chat. The native window already permits direct human interaction with the same
pages. Browser profile data stays beside machine state, outside the workspace and
distribution. Chromium owns cookies and storage; they are not copied into History.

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

Development verification: `npm run check` passed 228 tests. The real Chromium
witness in `tests/browser.test.ts` covers snapshots, form submission, image bytes,
tabs, cancellation of a hanging navigation, busy admission, persistent cookies,
close/reopen and rejected file navigation. `npm run test:browser` passed against
OpenRouter on Linux: nine HTTP 200 model requests, visual identification of a blue
bar and exactly one verified form submission. One incorrect element reference was
rejected; the model obtained a current snapshot and continued. Artifacts:
`/tmp/berry-browser-live-RUP3pa/`. These bounded cases do not establish general
website coverage.

Installed Windows verification also passed through the shared graphical client
and packaged native backend. The model used screenshots to save `Cedar: blue`
exactly once. The visible browser process came from
`C:\Berry\resources\runtime\browsers\chromium-1246\chrome-win64\chrome.exe`.
Hiding chat retained that window; closing it manually and sending another message
launched a new browser; quitting Berry closed the owned browser. Report and UI
capture: `C:\Users\LEGION\AppData\Local\Temp\berry-browser-desktop-kIdlaa\`.
The installed app, adapter, continuation implementation and Chromium executable
matched their build artifacts by SHA-256. The normal user profile reopened with
an editable composer. Its retained state was independently checked against the
updated composition using a read-only SQLite read and an in-memory continuation.
