# Native Desktop

Desktop embeds the stock Glass and starts its own local machine. Graph blocks,
the selected head, process journals and workspace files live under the native
application data directory. Closing and reopening the app preserves that data.
There is no machine selector or file synchronization with hosted web machines.

Closing the window keeps Berry running in the system tray (menu bar on macOS)
by default. Tasks and browser work continue. Click the tray icon or launch Berry
again to reopen Glass. The tray menu provides Settings and Quit Berry; explicit
quit drains the backend before exiting. Desktop settings can instead make window
close quit the application. This installation preference survives machine reset.

The resident supervisor checks the owned backend on reopen and periodically in
the background. It verifies both IPC and HTTP health, stops an unhealthy writer
before replacing it, and bounds crash recovery to three attempts. Recovery opens
the saved graph without resending tasks. A saved incompatible tool contract is
reported explicitly, never fixed by silently deleting history. Startup diagnostic
codes are recorded in `machine/startup.log` without credentials.

The distribution opens Berry's account screen at its fixed server address.
A retained session opens the local workspace automatically; otherwise the user
signs in. There is no API-key form or server selector in Desktop. Standalone OSS
compositions retain BYOK. Installation credentials use Electron safeStorage;
an unavailable OS key store or Linux basic_text backend permits only in-session
keys, never plaintext persistence.
Paid standalone account pairing uses a bounded browser handoff and a renewable
inference credential. The human session remains in the shell's account partition;
local and hosted inference share the account allowance. The explicit Cloud
development target continues to use its development orchestrator.

## Responsibilities

| Owner | Responsibility |
| --- | --- |
| LocalDesktop | Native setup, credential settings, one local backend and navigation |
| LocalRuntime | Child startup, IPC liveness, bounded stop and failure notification |
| ResidentDesktop | Window visibility, system tray and explicit application exit |
| DesktopPreferences | Native installation preferences shared by Glass and tray |
| Composition / ComputerTools | Shared machine and process-attachment lifecycle |
| HostComputer | Journals, streams, attachment/recovery and command workspace |
| HostPlatform | Shell, OS launch flags, termination and available OS observations |
| FileSystem / FileStorage | Native file values and immutable graph storage |
| Cloud | Accounts, installation credentials, subscriptions and inference accounting |

The command tool is `exec` on every platform. Its definition states the attached
language: Windows PowerShell 5.1 or POSIX Bash with pipefail. `spawn` uses the same
language. `stdin`, `stop`, file tools and browser automation retain their common
interfaces. `BERRY_NODE` names the bundled executable; browser-work includes the
correct invocation for each shell. WSL, Docker and a user-installed Node are not
required. Python and domain-specific programs are additional tool dependencies,
not silently claimed as installed.

Native execution has the user's filesystem and process permissions. It is not
container isolation. Desktop stops attached work at orderly shutdown. Windows
taskkill stops the current tree of a live root; containment of detached processes
across a runtime crash requires stronger OS support and is not claimed here.
Linux keeps its /proc observations. Missing Windows/macOS metrics remain absent.

## Browser identity

The pane guests (`persist:attach`) browse under the shell's own user agent and
Electron's own client hints. Sign-in gates admit that honest identity and refuse
a user agent claiming Chrome while the client hints say Chromium and no
`Sec-CH-UA` header is sent (probe 2026-09-18 with Electron 44: Google's
identifier step answered the honest identity with "Couldn't find this account"
and the Chrome-shaped one with "This browser or app may not be secure"; the
person had signed in here until the identity was changed on 2026-09-16 for
YouTube's anonymous "confirm you're not a bot", which a signed-in viewer is not
asked). Sign-ins live in that partition and outlive a machine reset, which
clears its cache only. Before touching the identity, ask the gate:
`npm run probe:identity` in this directory runs both identities against
Google's identifier step with an address nobody owns and fails when the honest
one is refused. The identity is Electron's, at the gates' mercy: should it ever
be refused, the road is a real browser (see `cloud/docs/browser-hosting.md`,
"Next: the person's own browser"), never a better disguise.

## Build and validation

Install the locked dependencies in the repository, clients/app and
clients/desktop. Then, on the appropriate build host:

```sh
npm --prefix clients/desktop run dist:win
npm --prefix clients/desktop run dist:mac
npm --prefix clients/desktop run dist:linux
```

Preparation builds the public package, installs its production dependencies and
verifies the pinned Node archive against the vendor's SHA-256 manifest. Packaging
refuses an OS/architecture mismatch. Windows emits NSIS, macOS DMG/ZIP and Linux
AppImage/DEB. Windows installer creation on Linux requires build-host Wine;
native Windows builds do not. This is not an end-user dependency.
On this WSL development host, `npm run desktop` builds and deploys the unpacked
application directly to `C:\Berry`. Run `C:\Berry\Berry.exe`; reinstalling is not
required after a rebuild. Completed NSIS installers are also copied there when
explicitly building a distribution. Deployment only stops that exact unpacked
executable and retires files recorded in its deployment manifest. Other files in
the destination and native account/machine data are preserved.
This is the packaged release application: ordinary launch has no Development
menu and ignores saved development endpoints. Only explicit development arguments
from the development launcher select the local Cloud harness.

To build a specific architecture, prepare the matching runtime, export Glass,
and pass the same architecture to electron-builder:

```sh
npm --prefix clients/desktop run runtime -- darwin x64
npm --prefix clients/desktop run renderer
cd clients/desktop
npm exec -- electron-builder --mac --x64 --publish never
```

The native acceptance workflow builds unsigned artifacts and runs platform
checks with the bundled target Node executable. Signing identities, macOS
notarization and a reviewed update/rollback
channel are required before public commercial distribution. Building an archive
alone does not establish acceptance on that OS.

```sh
npm run check
node --test tests/native-computer.test.ts tests/desktop-settings.test.ts
# After preparing runtime assets for the current operating system:
node scripts/desktop-test.ts
```

The installed-runtime witness uses a local scripted provider, executes a file
task through the real machine, checks that the provider key does not enter tool
processes and verifies restart without request replay. It spends no live tokens.
An explicit `--user-data-dir=<absolute path>` gives acceptance runs independent
native settings, credentials and machine state.

Changing from the old `bash` seed requires an explicitly fresh development
machine. Historical graph values are not migrated or rewritten. Existing
accounts and unrelated machine directories need not be deleted.

Vendor references: [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage),
[Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).
