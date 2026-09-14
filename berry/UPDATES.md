# Runtime and Desktop updates

Berry owns the machine compatibility and preparation contract for local and
hosted installations. `Composition.prepareUpdate()` returns readiness and, when
ready, closes World admission synchronously. `cancelUpdate()` releases it. Hosts
must confirm writer termination before replacing executables; ordinary shutdown
is an explicit interruption and must not be substituted for update preparation.

The first implementation refuses active calls, generations, running Computer
processes and unsettled executable work. It does not migrate a live process or
resume an ambiguous external effect. A waiting update is cancellable and expires
after 24 hours. A new request during the held barrier receives `machine_updating`
before acceptance; reads remain available.

`RuntimeCompatibility.inspect()` validates the selected closure and execution
lines without booting Composition or writing graph data. `open()` adopts recognized
unversioned state and establishes `runtime-format.json` before ordinary boot can
append updated instructions. Known format opens avoid a repeated full closure
scan. An unsupported requirement fails without erasing data. Raise the format
requirement deliberately when writing an encoding unsupported by participating
older readers; a release number alone is not a data migration policy.

Checkpoints with a format requirement use manifest version 2. The reader still
accepts version 1 checkpoints. Recovery preserves the format requirement as well
as graph closure and workspace; it does not restore account credentials or live
process memory. Old runtimes that predate the guard remain unsafe manual downgrade
targets. No automatic snapshot rollback is implemented.

## Desktop

`DesktopUpdates` delegates discovery, downloading and installation to
`electron-updater`. It owns only user intent, bounded deferral and orchestration
through the local runtime IPC adapter. Automatic installation on quit and
downgrades are disabled. Glass has one shared update panel in local settings and
the Desktop profile section, with a compact ready/scheduled indicator in the
workspace. Downloads are automatic by default; a preference disables them.

Distribution files and runtime data remain separate. Background download does
not stop a task. `Update and restart` prepares the runtime, waits if necessary,
executes the delivered runtime's read-only compatibility probe, asks the current
Glass frame to save and fence its presentation, confirms
termination and then invokes the vendor installer. It does not sign out,
reset the machine or erase the browser profile. A failed preparation cannot
launch an installer. Native update IPC is restricted to the main Berry window
at its application or configured account origin.

The downloaded package is staged in the background before it is offered as ready.
The candidate owns a separate directory; extraction never targets installed files
or machine state. It accepts one platform artifact whose SHA-512 and size match
the vendor event, validates the copy, and verifies its embedded `release.json`
against the selected version, OS and architecture. NSIS web installers are disabled.
Windows extracts the full NSIS payload, macOS extracts ZIP and checks the installed
app's designated signing requirement with `codesign`, and Linux reads the AppImage
SquashFS payload without executing the AppImage loader. Archive decoding uses
official 7-Zip 26.03 binaries, pinned at build time by publisher digests; they and
their license ship with the runtime. It does not depend on user-installed archive
tools, Wine, WSL or Docker. The build SDK is used only to bootstrap tool extraction.

After World is quiescent, the candidate's bundled Node executes its own
`dist/composition/runtime-probe.js` with `--permission`, read grants for its package
and the selected state directory, and no write grant. Helper processes receive
only explicit OS environment keys, never `NODE_OPTIONS` or provider credentials.
They are bounded and cancellable. The probe reports its protocol version, storage
format and observed head; a running machine requires an exact head match. The
original cached installer is hashed again after inspection and before activation.
No candidate probe runs normal startup, installs tools, invokes a model, changes
instructions or selects a new head. Node permissions constrain this trusted helper's
filesystem operations; package authenticity remains the delivery/signing boundary.

The common executable export `berry-machine/probe` is also available to Cloud
deployment hosts. Resolve it from the candidate package, grant that package and
state path read access, and run it under the same host preparation contract. A
probe of an actively changing machine is not an authorization to replace its writer.

Vendor references: [electron-updater v26 lifecycle](https://www.electron.build/v26/docs/features/auto-update/),
[7-Zip releases](https://github.com/ip7z/7zip/releases/tag/26.03),
and [Node 24 permissions](https://nodejs.org/docs/latest-v24.x/api/permissions.html).

`WorkspacePresentation` is shared by Web, Desktop and native Glass. It retains
unsent text and attachment bytes, dock selection and feed anchors by machine
identity, with a generation fence for reset. Selected media resolves through the
current runtime endpoint after restart. File picking and send acknowledgement
must settle before Glass acknowledges preparation; unsent content is never
automatically sent during restoration. A write failure keeps the draft in memory,
shows an actionable error and refuses restart. Draft storage uses the existing
IndexedDB adapter on Web/Desktop and Expo FileSystem in the native document
directory, rather than the temporary picker/cache directory. Legacy unscoped
`berry.draft` text is not attributed to an arbitrary account during migration.

Desktop accepts a save acknowledgement only from the exact main frame and nonce
it asked. The wait is bounded to 15 seconds; renderer navigation, loss or a late
reply invalidates it. Deferred-update cancellation reopens editing and machine
admission. The same save path runs during ordinary workspace use, not just updates.

Development and unpacked test builds do not contact the production update feed.
Release preparation explicitly enables it; this avoids offering an unsigned
development artifact as an automatic consumer update. The configured public feed
is the GitHub releases of `turing-machines/berry`. Private repository tokens are
not included in clients.

## Preparing a release

Prepare the exact native runtime and Glass assets using the existing build jobs;
the runtime preparation script accepts `BERRY_RUNTIME_PACKAGE` to reuse a verified
shared artifact. On the target OS with matching prepared architecture, run:

```sh
npm run desktop:release -- 1.0.0 x64
```

Set `BERRY_ACCOUNT_ORIGIN` to the intended HTTPS account origin. Windows requires
the vendor signing environment (`CSC_LINK` or `WIN_CSC_LINK`, with its password)
and `BERRY_PUBLISHER_NAME` matching the certificate. macOS requires signing and
the vendor notarization credentials. The release command enables forced signing
on those platforms, restores the checkout's distribution configuration afterward,
and packages with publishing disabled. Linux AppImage delivery currently uses the
vendor feed checksums over HTTPS; this is not a TUF signing implementation. DEB
package-manager delivery must be configured separately before promising unattended
DEB updates.
In-app activation is enabled for Linux AppImage distributions only; DEB upgrades
remain owned by the package manager. Cross-platform runtime preparation disables
host-specific npm `.bin` links: shipped tools use their explicit module entrypoints.

Install and test the artifacts before publishing a stable release and its generated
`latest-<arch>*.yml`, blockmaps and platform artifacts. Architecture-specific
channels keep independently packaged x64 and arm64 metadata from overwriting each
other. Publish complete assets before
making a release discoverable. Release versions must increase; do not overwrite
the bytes of an existing release. A recovery release still must read the latest
stored state. Signing, notarization and a published feed are operational release
gates, not provided by passing unit tests.

## Remaining release gates

The architecture foundations and Desktop orchestration are implemented. They do
not yet establish a production rollout across every platform. Remaining gates:

- Installed signed A-to-B upgrades and power-loss/installer-failure acceptance on
  Windows, macOS and Linux; certificate rotation and publication automation.
- Presentation acceptance across released binaries and native devices, including
  simultaneous editing in multiple web tabs and media-driven feed reflow. Drafts,
  dock selection and feed anchors are implemented; playback positions and internal
  state of arbitrary embedded pages are not captured by the workspace record.
- Historical-version fixtures and forward repair tooling beyond the current
  storage epoch. Candidate preflight is implemented; it does not implement data
  migration or promise that a newer writer can be rolled back to an older binary.
- Cloud per-machine release selection, safe fleet canaries and mixed-version
  gateways. Single-host deployment consumes shared preparation IPC, confirms
  writer stops and probes every registered machine disk before activation;
  automatic rollback also requires a compatible old reader. The first transition
  from a release without that protocol requires reviewed maintenance acceptance.
- Mixed client/server version negotiation, retained web assets, and mobile store
  update acceptance. Expo OTA is not enabled by this change.

The private Cloud research document `docs/update-architecture.md` records the
industry evidence, target UX and subsequent rollout stages. Memory, Processor and
the model tool surface contain no update manager.

## Packaged compatibility acceptance

After preparing the runtime and producing the platform installer, run on that OS:

```sh
BERRY_VERIFY_DESKTOP_UPDATE=1 node --test tests/desktop-candidate.integration.ts
```

`BERRY_UPDATE_ARTIFACT` selects a specific installer, and `BERRY_UPDATE_RESOURCES`
selects the directory containing the prepared `runtime/`. macOS additionally needs
`BERRY_UPDATE_INSTALLED` pointing to the signed installed app whose owner is trusted.
This acceptance stages the actual artifact, creates a standing fixture machine,
inspects it through the candidate's bundled executable, compares every saved byte,
and resumes the installed version. Windows/Linux CI runs it before uploading a new
Desktop artifact; macOS signature-chain acceptance remains a signed-release gate.

Local validation on 2026-09-14 passed against a complete Windows x64 NSIS package
using its bundled Node executable: the candidate read the prepared head, every
stored file retained its checksum, and the installed runtime resumed afterward.
This verifies extraction and compatibility inspection, not signed A-to-B installation.
