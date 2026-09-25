# Shared clients and resident desktop

The shared workspace includes a draggable dock separator with bounded widths,
Arrow Left/Right and Home/End keys, and a saved width preference. The web/desktop
implementation follows the WAI-ARIA window splitter's `separator` role and
`aria-valuenow` ([pattern](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)).
Native browser guests are temporarily hidden while dragging so they cannot
intercept pointer input; their bounds are refreshed when the drag ends.

Web/desktop scrollbars follow the active light/dark palette through CSS
`scrollbar-color` ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/scrollbar-color)).
They update with manual or system theme changes, including the composer and
scrolling panels. Third-party pages keep their own styling.

Settings exposes [machine reset](RESET.md) when the host supports it. It requires
an explicit second confirmation and reports progress and reconciliation errors.

Dock and theme acceptance passed in the exported web client, including dragging,
keyboard limits and scrollbar color changes. Artifacts:
`/tmp/berry-client-ui-jC9UkE/`. Installed Windows acceptance with a native browser
guest is recorded in [Reset](RESET.md#verified-implementation).

Date: 2026-09-25. Shared UI, native desktop hosting and Windows packaging are
implemented. Acceptance evidence is recorded below; untested targets are explicit.

One React Native application renders through Expo and React Native Web. Electron
packages that web export for Windows, macOS and Linux. The machine has one source
implementation; its host runs in the operating system where desktop starts.
Provider SDKs, credentials, commands and SQLite stay outside the renderer.

## Reference and boundaries

The protected legacy supplied visual and behavioral references: a narrow Chat/
Settings rail, a conversation column bounded at 760 px, a floating multiline
composer, attachment thumbnails, galleries and document/audio/video views,
an expandable side dock, light/dark palettes, and resident desktop behavior.
The strawberry icon is a reused project asset. Legacy accounts, history formats,
platform singletons and internal architecture are not dependencies of this code.

Expo calls this a "universal app"; React Native names "platform-specific file
extensions"; Electron uses "renderer process", "Tray" and "safeStorage".
Primary references checked on 2026-09-25:
[Expo web](https://docs.expo.dev/workflow/web/),
[platform code](https://reactnative.dev/docs/platform-specific-code),
[Electron processes](https://www.electronjs.org/docs/latest/tutorial/process-model),
[Tray](https://www.electronjs.org/docs/latest/api/tray),
[safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage).

```text
clients/
├── cli/main.ts              command-line client
├── app/
│   ├── App.tsx              environment, theme and conversation composition
│   ├── assets/icon.png      shared Berry artwork
│   ├── src/
│   │   ├── api.ts           authenticated HTTP and bounded SSE decoding
│   │   ├── conversation.ts  drafts, pending receipts and recorded output view
│   │   ├── theme.tsx       system/light/dark preference
│   │   ├── components/     layout, composer, messages and attachments
│   │   └── platform/       transport, storage, file selection, playback, sharing
│   └── scripts/            browser and installed Windows acceptance
└── desktop/
    ├── main.mjs            Electron composition and narrow IPC admission
    ├── machine.mjs         native backend startup, reuse and bounded shutdown
    ├── resident.mjs        window visibility and tray lifetime
    ├── browser.mjs         native guest views and restricted Playwright connection
    ├── preload.cjs         local connection, credential setup and dock geometry
    └── assets.mjs          packaged UI listener and content policy

composition/desktop-host.ts  same assembly/machine with desktop IPC lifecycle
scripts/desktop-runtime.ts  checksum-verified native Node and production sources
scripts/desktop-build.ts    shared export and target packaging
scripts/desktop.ts          Windows delivery to C:\Berry
```

`Conversation` owns client state and publishes snapshots. `Api` owns requests
and SSE parsing through `eventsource-parser`. React renders and forwards actions.
Platform facilities are explicit dependencies. The client imports the pure media
contract and type-only machine views; it cannot construct a machine or import a
provider SDK. Desktop invokes a separate host using packaged Node.

## Conversation and media

The client attaches to the startup execution and sends canonical text/media.
Provisional text is replaced by the authoritative `response.completed` answer.
User-provided JSON never becomes an assistant answer. Activity shows recorded
calls. There is one continuing chat, without a New conversation action.
Stop response cancels work, not the chat. The composer remains editable while
offline or after cancellation; dispatch still requires a connection. Sending
after a terminal execution requests its recorded continuation and retains the
earlier transcript and model context. Switching to settings retains the
subscription and draft.

Pending input identity is persisted before dispatch. An uncertain receipt is
retried with that identity. Reconnecting never starts work implicitly.
The machine supplies the current execution at the end of the continuation chain;
an old locally saved execution cannot pin the UI to a cancelled predecessor.
Output is disposable and refetched from the recorded chain after client reopen;
cursors are not persisted without their view. Drafts and pending submissions are scoped by
endpoint and machine identity. Complete terminal replay returns an unaccepted
pending message to the draft. Automatic stream reconnect stops after three
failures or caller cancellation.

The composer accepts any media MIME type, totaling at most 3 MiB of inline bytes.
The selected model/adapter still decides which modalities it supports. Images
have galleries, audio/video have platform playback, and PDF/text have desktop/web
previews. Text previews stop at 256 KiB. Other files remain downloadable. Native
document viewing uses sharing to an external app. This UI adds no recording,
transcription, cloud uploads or automatic model substitution. See [Media](MEDIA.md).

Presentation storage holds drafts and themes, never provider keys. Web access
tokens stay in session storage; mobile tokens use SecureStore. A storage quota
failure is visible and prevents dispatch under a newly generated input identity.

## Native machine and tray

Desktop ships the machine source, production dependencies and native Node 24.
Its [browser](BROWSER.md) uses Electron's Chromium in native `WebContentsView`
guests inside the right-hand dock. Direct input and rendering belong to those
pages, with a separate persistent session outside the installation. Playwright
MCP operates the same guests through a restricted debugger endpoint. Closing or
hiding the dock retains the pages; quitting closes the guests and owned backend.
Guest scripts have no Node integration, app preload or credential IPC. The
shared renderer owns the toolbar and supplies view geometry; desktop does not
use the remote server's frame stream. See [Browser](BROWSER.md).
The archive is checked against Node's published SHA-256 manifest. Build staging
is generated content, never user state. [Workspace](WORKSPACE.md) specifies the
Windows and POSIX command-cleanup guarantees.

Before starting, the owner checks the installation endpoint using its bearer
token and machine identity. A healthy backend is reused. An unresponsive live
owner is an error, not permission for another writer. SQLite independently
enforces exclusive ownership. Concurrent starts share a promise. A second
desktop instance opens the existing window.

Closing the window hides it; the tray remains. The tray opens Berry, shows
machine status and offers Quit Berry. Quit requests graceful shutdown and waits
for cleanup, with bounded forced termination if needed. Loss of parent IPC also
closes the owned backend. An attached backend belonging to another owner is not
killed. Failed starts surface an error; there is no infinite restart loop.

The profile is `Berry Language Machine` under OS application data. Windows uses
`%APPDATA%\Berry Language Machine`. Its `machine/` directory holds `machine.sqlite`,
the private live connection descriptor and `workspace/`. These are outside the
distribution. Electron `--user-data-dir` selects an isolated acceptance profile.
`machine/host.json` retains the allowlisted command environment captured during
initialization. Later launches reuse it: Explorer, shells and automation can
otherwise supply different PATH/TEMP values and invalidate pinned Tool versions.
Publication is exclusive and atomic. Provider keys are excluded. Changing this
host policy deliberately remains subject to active-binding compatibility.
Electron and Chromium logs also live under the profile's `logs/` directory:
[setAppLogsPath](https://www.electronjs.org/docs/latest/api/app#appsetapplogspathpath),
[log-file](https://www.electronjs.org/docs/latest/api/command-line-switches#--log-filepath).

First setup accepts an OpenRouter key for the default assembly. Electron's main
process encrypts it through `safeStorage` into `credentials.bin`, then passes it
over private IPC to the host. The key never enters the browser connection,
history, logs, package or command environment. Linux rejects `basic_text` secret
storage. Operator-supplied environment credentials are also supported; no `.env`
is packaged.

The UI listener uses `http://127.0.0.1:17891`; the machine normally uses
`http://127.0.0.1:17890`. The host allows exactly that UI origin and still checks
the bearer token. The renderer is sandboxed with context isolation and no Node
integration. Preload exposes connection and setup only, with main-process sender/
frame checks. [Server](SERVER.md) defines the shared network API.

## Build and acceptance

Install separately with `npm ci`, `npm --prefix clients/app ci`, and
`npm --prefix clients/desktop ci`. Expo/Electron dependencies stay with clients.

- `npm run client`: web development. Supply its exact origin to the separately
  started machine through `BERRY_CLIENT_ORIGIN`.
- `npm run client:build`: shared web export.
- `npm run desktop:build -- win32 x64`: unpacked Windows build. Use `darwin arm64`
  or `linux x64` on the appropriate build host for those targets. Signing and
  installers are separate from this development package.
- `npm run desktop`: full Windows build and delivery into `C:\Berry`, retiring
  manifest-owned files. Explicit `--replace` validates the source distribution
  first, then removes all previous destination contents. Profile data and
  protected `berry/` source are outside that operation.
- `npm run check`: both TypeScript projects, dependency walls and bounded tests.
- `npm run test:client`: exported UI in Chromium with a controlled transport
  fixture and real machine/server. Install Playwright Chromium or supply an
  executable through `BERRY_CHROMIUM`.

Controlled tests cover lost acknowledgements, replay, terminal recovery, drafts,
closure during dispatch, invalid cursors, deployment ownership, static-server
boundaries, tray lifetime and cancelled startup. `tests/desktop-runtime.mjs`
runs with native OS Node against the staged runtime. It checks startup/reuse,
commands, timeout, files and reopening. `clients/app/scripts/desktop-live.mjs`
is separate paid acceptance of the installed Windows executable: text/image
inference, native tools, encrypted setup, tray lifetime, quit and durable restart.

Web acceptance passed upload, image/text/PDF/audio/video views, download equality,
themes, multiline composition, saved drafts, reload without duplicates and narrow
web layout. Artifacts: `/tmp/berry-client-ui-PTIETS/`.

Native Windows runtime acceptance passed startup/reuse, native execution,
timeout, file versions, shutdown and reopening with changed launcher PATH and
locale. Artifacts: `%LOCALAPPDATA%\Temp\berry-native-runtime-63nsNa\`.
Installed `C:\Berry\Berry.exe`
then passed paid acceptance with the real default model: two answers and eight
machine calls, including native `exec` and file tools. Independent file reading
confirmed `Cedar: blue: win32`. Closing the window retained the backend; a second
launch reused it and restored the window. Quit removed the live endpoint; restart
retained the execution and all calls without another inference. Encrypted setup
and absence of the raw key in its credential file were also checked. Artifacts:
`%LOCALAPPDATA%\Temp\berry-desktop-live-ky7nHa\`.

After the host-environment fix, ordinary Windows `Start-Process` launched the
installed app and its native backend successfully. The existing default profile
remained idle with zero calls, and Windows UI Automation found the enabled chat
screen. Installed executable, app archive, Node runtime and host source hashes
matched the staged distribution; no files outside the deployment manifest were
found in `C:\Berry`.

`npm run check` passed 221 tests plus both TypeScript projects and dependency
checks. The Windows distribution replaced the previous `C:\Berry` contents.
macOS/Linux builds and mobile runtime behavior are not verified. Android testing
is postponed; iOS builds and simulators are not run.

The single-chat correction passed 224 tests and both TypeScript/dependency
checks. The new UI witness types through keyboard events, stops an execution,
types and sends again, and reloads both answers without duplicates. It asserts
that the composer is editable, rather than merely enabled: a read-only textarea
can report enabled. Web artifacts: `/tmp/berry-client-ui-KYv1ck/`.

Installed Windows acceptance also passed keyboard typing, cancellation and a
follow-up with the retained project name, image understanding and native tools.
Both answers survived application restart without repeated inference. Artifacts:
`%LOCALAPPDATA%\Temp\berry-desktop-live-ByNy1Q\`. The original default profile
that exposed the read-only bug passed a separate keyboard check; its draft was
restored and no message was sent. Installed app archive and host source hashes
matched the staged package.

The server browser and shared UI checks cover streamed presentation. They do not
establish the native desktop guest behavior. [Browser](BROWSER.md#delivery-and-acceptance)
records the separate installed Windows acceptance for the embedded dock.
