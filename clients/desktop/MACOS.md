# macOS development and platform qualification

Research and source preparation: 2026-10-14. Local work runs in Linux/WSL.
Native macOS 15 jobs passed on both architectures in
[run 38530210456](https://github.com/turing-machines/berry/actions/runs/38530210456),
source `4305fc8c83baec22045db9b280e2444d25b51ac2`. Each job passed the selected
owner checks (226 tests, 64 explicit skips), built and verified the signed `.app`,
exercised its shipped runtime, and installed/replaced its own running private
instance while preserving the original immutable History export and machine ID.
This is a development starting point, not physical-device or production-release
acceptance. The support work includes backend owners and native devices as well
as the desktop shell. Original failed compiler/signing/smoke attempts remain in
the workflow history and `artifacts/macos-ci-20261014/`.

## Start on a Mac

Use a currently supported macOS release, a native arm64 Node on Apple Silicon or
a native x64 Node on Intel, and the Xcode Command Line Tools. The packaged Node
24.21.0 requires macOS 13.5 or later; that is also the app's declared technical
floor. A floor is not evidence of testing every macOS version. The CI matrix uses
macOS 15 on both architectures. No iOS tooling or simulator is needed.

Check the host before installing dependencies:

```sh
xcode-select -p
xcrun --sdk macosx swiftc --version
node -p 'process.platform + "/" + process.arch + " " + process.version'
```

Use Node 24.21.0 to match the pinned build and CI environment. From the repository
root, install the separate dependency closures:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run native:prepare
npm --prefix clients/app ci --ignore-scripts --no-audit --no-fund
npm --prefix clients/ui-kit ci --ignore-scripts --no-audit --no-fund
npm --prefix components/acp/bridges ci --ignore-scripts --no-audit --no-fund
npm --prefix clients/desktop ci --no-audit --no-fund
```

`native:prepare` repairs the pinned node-pty macOS helper's executable bit and
compiles the AVFoundation and native process-observation helpers. It never runs shell startup files, installs a
global compiler, opens the microphone or changes the user's Berry History. Run it
again after a fresh dependency installation. Runtime startup never compiles a
helper or installs missing software. Missing native inputs remain explicit errors.

Build on the actual target architecture:

```sh
npm run desktop:build -- darwin arm64
node scripts/macos-package.ts clients/desktop/release/mac-arm64/Berry.app
node scripts/macos-smoke.mjs clients/desktop/release/mac-arm64/Berry.app
node scripts/macos-install-smoke.mjs clients/desktop/release/mac-arm64/Berry.app
```

For Intel, use `darwin x64` and `clients/desktop/release/mac/Berry.app`. The smoke
witness uses a private profile, Home, workspace, machine and ephemeral ports. It
loads the shipped Node and native dependencies, checks file boundaries, PTY,
boot evidence, backend startup, native menus, WebRTC peer creation/release,
synthetic audio framing, hide/reopen and Quit. It retains its
report, screenshot and native diagnostics in the printed `berry-macos-smoke-*`
directory. It uses no provider credentials or inference. Microphone capture,
Keychain access, Finder URL dispatch and sleep/wake require separate native trials.

The installation witness uses a separate application copy and private profile.
It runs the canonical installer twice, including replacement of its own running
shell/backend, compares the exact export of the original History root and machine identity, and
confirms the new shell's native signature identity. Its destination and profile
contain Unicode, spaces and a literal escaped-looking name. Both native CI trials
passed; they were not executed on this Linux host. They do not use `/Applications` or the
ordinary user profile, and do not prove physical-device or Keychain behavior.

History comparison uses the running owner's authenticated bounded `/bundles`
export, then requests the same immutable root after replacement. It never opens
a second SQLite reader while the live machine holds its exclusive writer.

The CI archives the exact built development package before runtime trials and
uploads it separately from diagnostics, so a failed trial retains its original
package. Artifacts are named `macos-<arch>-<source-sha>` and
`macos-<arch>-<source-sha>-diagnostics`, with a 14-day CI retention period. Retain
release evidence elsewhere before that period expires.

## Install and update on a Mac

Use the current checkout's installer with a frozen verified bundle:

```sh
npm run desktop -- --source /path/to/Berry.app
```

Without `--source`, the command builds the native target first. The default
destination is an existing `/Applications/Berry.app`, otherwise
`~/Applications/Berry.app`. `--destination /path/to/Berry.app` selects another
writable location; the command does not invoke `sudo` or modify permissions.
Ordinary user data stays in
`~/Library/Application Support/Berry Language Machine`. An explicit `--profile`
selects a different profile and prevents URL-association registration. Independent
trials also use a separate destination, `--isolated` and optionally
`--machine-config /path/to/assembly.yaml`.

Before interruption, the installer stages with native `ditto`, verifies the exact
bundle bytes/executable modes/links and code signature, and checks retained UI
catalogs. A per-installation SQLite lock excludes another installer. A private
pending marker closes new shell admission for this profile; an exact executable
Quit request stops its running shell and owned runtime, including active work.
The shared History compatibility reader and stable writer fence protect bundle
replacement. The original `.app` remains in a generated staging directory until
the installed shell/runtime reach verified startup. User History, credentials,
configuration and other profile files are not replaced. No idle-work requirement
or additional confirmation is introduced.

Interrupted replacements retain the marker and previous bundle for a verified
retry through the same command. A failed restart retains its prior bundle for
diagnosis; previously failed generated stages are not swept automatically. The
installer refuses a foreign running profile, unexpected shared bundle use or a
backend with no confirmed shell owner. It never kills an unrelated or merely
stale PID. A crashed orphan without ownership evidence still needs native
diagnosis; this path has not been accepted on macOS yet. Normal restarts use the
native account and selected launchd GUI-session variables rather than inheriting
npm/provider/preload settings.

Installation observes executable paths with the signed candidate's bounded
`libproc` helper. Darwin `ps` passes command paths through
`strvis(VIS_NOSLASH)`; its human-readable output cannot establish exact paths for
Unicode/control bytes and literal escaped-looking spellings. The helper sends
raw NUL-framed path bytes. Its reader validates UTF-8, framing, PID uniqueness and
bounds without lowercasing, Unicode normalization or unescaping. An unavailable
path retains its PID as unknown; it cannot confirm owner exit. The helper never
signals processes or supplies cryptographic executable identity. The installer
uses the verified staged helper before replacement and the installed helper
after replacement. Both helpers are built before signing; startup never compiles
them. Swift compiler and selected macOS SDK identity participate in build reuse.

## Whole-platform coverage ledger

| Boundary and owner | Source preparation | Native evidence still required |
| --- | --- | --- |
| Files: `adapters/workspace` | Absolute paths under the configured root spelling map to its captured physical root, including `/var` and `/tmp` aliases. Internal symlinks, traversal and special files remain refused. Byte versions, exclusive creation, atomic replacement, executable modes and directory bundles retain their existing contracts. No global lowercasing or Unicode normalization rewrites filenames. | Default APFS and case-sensitive APFS; composed/decomposed Unicode names; collision refusal; TCC-denied folders; mode preservation; volume loss and full disk. |
| History: `adapters/stores/sqlite.ts` | macOS writers enable SQLite `fullfsync` in addition to `synchronous=EXTRA`, for the initial connection, staged Reset database and reopened generation. Lifetime writer exclusion and WAL recovery remain SQLite-owned. | Writer collision, SIGKILL/reopen, Reset recovery, read-only probes and disk errors on the actual filesystem. Software tests do not prove power-loss durability of a device. |
| Processes: `components/computer` | POSIX groups and finite owner deadlines already serve macOS. New boot evidence uses XNU `kern.bootsessionuuid` and hashed `IOPlatformUUID`; missing/invalid evidence remains unknown. Installation observes raw executable paths through a bounded libproc helper rather than escaped `ps` text; unavailable paths remain unknown. A boot-volume UUID or wall-clock estimate never substitutes for a boot session. | Native helper compilation; Unicode installation/profile paths; descendant cleanup, timeout, cancellation, backend loss/reattachment, machine reboot and unchanged historical outcomes. Escaped sessions remain outside ordinary group containment. |
| PTY and terminal | Build/source preparation sets the pinned macOS `spawn-helper` to 0755 before signing. Actual target prebuilds are required; Electron does not rebuild backend addons for its own ABI. | Packaged Node launch, input, resize, cancellation and complete process cleanup on both architectures. |
| Host process environment | The existing explicit environment boundaries now carry macOS `TMPDIR` and `LC_CTYPE` through the shell/backend, Computer owners, ACP and native WebRTC helper. A new GUI launch uses a native UTF-8 locale; the standalone host uses `en_US.UTF-8` on Darwin instead of assuming glibc's `C.UTF-8`. Retained host configuration is not rewritten implicitly. | Actual locale availability, per-user temporary files, Finder versus terminal launch and native harness subprocesses. |
| Executable discovery and ACP | The shared source already scans explicit PATH, Homebrew and bounded version-manager locations without executing candidates. macOS uses POSIX path rules and exact metadata/byte review. Local launch and ACP file/terminal operations use the existing Computer owner. | Finder's sparse PATH, Homebrew symlinks, native installed harnesses, interactive authentication, file callbacks, attachments, terminal output and restart. Custom installation roots must be explicit. |
| Secrets | Desktop `safeStorage` uses the existing key-protection IPC owner; vault files and directories retain POSIX private-mode checks. No provider key is added to general process environments. | Keychain first access, refusal/locked Keychain, application updates, native-account login and encrypted retained secrets. Stable Developer ID signing is a separate release requirement. |
| Native audio | New `berry/avfoundation-audio@1` supplies ordinary discovery, finite capture and task-scoped segmented recording. It chooses one `AVCaptureDevice.uniqueID`, validates every delivered PCM buffer and bounds acquisition/output. It never silently selects the default device or reopens a failed use. Native compilation and the synthetic CoreMedia framing witness passed on both CI architectures; neither physical capture nor packaged acceptance follows from that step. | Retained packaged artifact identity, actual input capture, permission denial/revocation, unplug, rate changes, producer pressure, stop/drain, shutdown and physical acoustics. |
| Browser and WebRTC | The isolated Electron guest browser and locked macOS wrtc prebuild stay behind existing Browser/Resource boundaries. The package inspector requires the actual target addon. Darwin's implementation identity includes the exact signed addon digest; host/worker disagreement refuses before native loading. A separate native source/CA candidate recipe is prepared below. Renderer microphone permission still requires a trusted top-level application request and OS consent. | Guest screenshots/downloads, file upload, native candidate compilation/ABI, WebRTC negotiation, real capture/render, TLS/TURN, WAN and browser/device loss. Native-addon availability or byte identity alone proves none of these. |
| Shared client and shell | macOS uses native application/edit/window menu roles, traffic-light placement, Dock activation, `open-url`, `.webloc` shortcuts and a menu-bar resident lifetime. Per-window menu removal is limited to its Windows/Linux API. Microphone usage text and minimal JIT/audio entitlements are declared. | Cmd shortcuts, system dialogs, clipboard, drag/drop, Retina/multiple displays, notifications, URL activation, close/reopen, sleep/wake and Quit on a real desktop. |
| Models, routines, server, State, Schedules, MCP and HTTP services | Their common machine contracts remain shared; no macOS-specific core or provider loop is introduced. Native source checks exercise the relevant file/process/storage dependencies. | Account/provider calls and end-to-end agent tasks on the Mac, including restart and timer behavior after sleep. Linux evidence is scoped to Linux. |
| Docker services and sandbox | The adapter requests an actual Linux Docker engine and validates its quota features. A macOS host may use a separately installed compatible engine/VM. The bounded ext4 Workspace contract remains a Linux-volume feature. | Docker socket/context selection, bind-mount sharing, VM resource limits, cancellation and volume identity on the chosen installation. Local native cwd access is not a sandbox. |
| Builds, installation and distribution | Separate native arm64/x64 CI jobs build `.app` bundles and retain source/build receipts. Package fingerprinting covers bytes, links and executable bits while allowing internal framework links. The native transactional installer shares the existing History fence/compatibility owner and verifies the running artifact. A separate signed-release promotion path preserves the qualified development source. Receipts stay outside the signed app. | Successful hosted jobs, native package/installation witnesses, Developer ID release and human platform trials. The existing Windows desktop evaluation driver and Linux bubblewrap nightly runner do not qualify macOS. |

## Native audio implementation

The Swift helper uses AVFoundation's capture pipeline to decode the explicitly
selected device to PCM16 little-endian, mono, 16000 Hz. It verifies the delivered
ASBD, sample count and block length instead of assuming the requested settings
were honored. There is one capture session per admitted use. A format or timestamp
clock change, device loss or native session error stops that original use.

Discovery does not ask for microphone permission or start capture. An admitted
capture may request OS consent, waiting at most five seconds. Setup consumes the
same finite wall-time allowance; a slow response can produce a refusal or partial
interval. No automatic recording retry follows permission changes.

Packet positions count delivered decoded PCM. Timestamps preserve CoreMedia
presentation ticks with their declared timescale/epoch; they do not claim a
hardware sample clock synchronized to History. Silence means measured zero PCM.
Discontinuity detects observed timestamp gaps, without asserting gap-free physical
capture. The capture queue retains at most one bounded segment; native output has
two pending frames, one writer frame and one terminal frame. Stdout pressure ends
the original use. OS loss or forced helper termination leaves unreported tail
uncertain.

`stopRunning()` is synchronous; the owner subsequently joins the delivered serial
callback queue. Confirmed drain describes those delivered client callbacks, not
unreported hardware/driver buffering. A lower bound of observed discarded samples
is retained. The owner never tears down a session inside its native callback.
The native `self-test` feeds actual synthetic CoreMedia buffers through the same
format validation and framing code. It opens no physical input and cannot prove
OS permission, capture conversion or device quality.

## Native WebRTC trust preparation

The locked Intel and Apple Silicon addon archives were independently checked
against their npm SHA-512 integrity. Static inspection finds neither ISRG Root
X1 nor X2 in their builtin CA bytes. This is a native TURN TLS qualification
concern, not a claim that a particular Mac handshake has failed: neither addon
was executed here. The source build updates only the generated CA store and
preserves hostname and certificate verification.

The [native macOS candidate recipe](../../components/webrtc/native-build/README.md#native-macos-candidate-preparation-2026-10-14)
captures a native compiler/SDK/dependency input set and rechecks it before an
isolated build for the host architecture. This separate dependency build requires
full Xcode; ordinary Berry preparation above requires the Command Line Tools.
Candidate receipts remain unqualified, and the reviewed artifact selector does
not accept new Mac candidates automatically. Native load, trust refusals, media,
playout and the final signed addon bytes need their own acceptance evidence.

The ordinary Darwin component includes the final signed addon SHA-256 in its
implementation identity. It preserves that original identity for its lifetime,
checks bytes before opening, and requires the worker to agree before loading the
SDK. A signing change therefore cannot borrow an npm-only predecessor identity.
The hash does not replace code-signature or network qualification checks.

## Signing and release boundaries

Development builds explicitly use ad-hoc signing with Hardened Runtime disabled.
They are source-testing artifacts, not Developer ID/notarized releases. Do not
disable Gatekeeper, strip quarantine recursively, reset TCC or clear a Keychain
to make a trial pass. A downloaded development artifact may require the user's
ordinary macOS security approval; record that condition separately.

The pinned official Electron signer signs Mach-O files and nested code bundles,
including shipped Node, PTY/addons and the AVFoundation helper. Fonts, WASM and
other data are sealed resources. Distribution staging removes other platforms'
PTY prebuilds; source dependency preparation preserves them.

Public release requires an owner-controlled Developer ID Application certificate
installed in Keychain and an existing `notarytool` Keychain profile. The prepared
promotion command signs a new copy with Hardened Runtime/JIT/audio entitlements,
verifies the explicit team and secure timestamp, submits to Apple, staples and
validates the ticket, checks Gatekeeper, and runs the packaged witness against
the final signed bytes. It archives those bytes and writes a new external package
receipt and `release.json`. It neither rebuilds nor changes the frozen input.

```sh
npm run desktop:release:macos -- \
  --source /path/to/qualified/Berry.app \
  --output /path/to/new-release-directory \
  --identity 'Developer ID Application: Your Organization (ABCDEFGHIJ)' \
  --team ABCDEFGHIJ \
  --keychain-profile 'Berry Notary'
```

Executing this command sends the selected bundle to Apple's notary service. It
does not publish a release elsewhere. Submission waiting is bounded; a timeout
can leave an accepted remote submission unknown locally. Retain its logs/ID and
reconcile through `notarytool info`/`log` before a deliberate new attempt. There is
no automatic upload retry. Signing/notarization have not run here. A development
package cannot qualify signed Keychain/TCC identity across updates; those need
real native trials. No private certificate/password belongs in source, command
arguments or trial artifacts.

## Primary sources checked

| Source | Decision informed |
| --- | --- |
| [Node 24 supported platforms](https://github.com/nodejs/node/blob/v24.x/BUILDING.md), [pinned Node release](https://nodejs.org/en/blog/release/v24.21.0) | Both native architectures; macOS 13.5 runtime floor. |
| [Electron 44 release](https://www.electronjs.org/blog/electron-44-0) | Electron itself requires macOS 13+, so bundled Node sets the higher floor. |
| [electron-builder v26 macOS configuration](https://www.electron.build/v26/docs/mac/) | Use the installed v26 flat signing schema, explicit ad-hoc identity and development Hardened Runtime setting. Current v27 documentation uses a different schema. |
| [node-pty upstream defect](https://github.com/microsoft/node-pty/issues/919) | The 1.1.0 archive ships both macOS spawn helpers without executable bits; the checked local pinned files confirm 0644. |
| [SQLite fullfsync](https://www.sqlite.org/pragma.html#pragma_fullfsync), [sync flags](https://www.sqlite.org/c3ref/c_sync_dataonly.html) | `synchronous=EXTRA` and `F_FULLFSYNC` address different parts of durability. The latter can increase disk latency. |
| [Apple XNU boot-session source](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_sysctl.c) | The actual boot-session UUID is distinct from volume identity and boot-time estimates. |
| [Apple APFS filename rules](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/APFS_Guide/FAQ/FAQ.html), [file access guidance](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/AccessingFilesandDirectories/AccessingFilesandDirectories.html) | Preserve spelling; treat filesystem case/normalization behavior as a host property; do not assume directory enumeration order. These archived sources describe design, not current Berry acceptance. |
| [Darwin locale utility](https://github.com/apple-oss-distributions/adv_cmds/blob/main/locale/locale.1), [Python's locale portability design](https://peps.python.org/pep-0538/) | Native locale names and overrides differ from glibc; verify the actual host rather than assuming `C.UTF-8` everywhere. |
| [AVFoundation discovery](https://developer.apple.com/documentation/avfoundation/avcapturedevice/discoverysession), [audio output settings](https://developer.apple.com/documentation/avfoundation/avcaptureaudiodataoutput/audiosettings), [stopRunning](https://developer.apple.com/documentation/avfoundation/avcapturesession/stoprunning()) | Explicit device selection, requested decode settings verified against actual buffers, synchronous stop followed by callback join. |
| [Apple capture authorization](https://developer.apple.com/documentation/avfoundation/requesting-authorization-to-capture-and-save-media), [Electron media consent](https://www.electronjs.org/docs/latest/api/system-preferences) | Usage descriptions and OS consent remain separate from Berry grants. |
| [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) | macOS key protection uses Keychain; a consistent signature matters across builds. |
| [Electron Menu](https://www.electronjs.org/docs/latest/api/menu), [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window) | macOS has an application menu; per-window `setMenu` is a Windows/Linux API. |
| [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), [notarization issues](https://developer.apple.com/documentation/security/resolving-common-notarization-issues) | Public distribution needs signed nested code, Hardened Runtime, secure timestamps and notarization; development checks do not replace them. |
| [Official Electron signer](https://github.com/electron/osx-sign), [Apple signing tasks](https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html), [notarytool migration](https://developer.apple.com/documentation/technotes/tn3147-migrating-to-the-latest-notarization-tool) | Reuse the pinned signer, distinguish code from resource data and use stored Keychain credentials with the current notarization tool. |
| [Apple CodeDirectory hashes](https://developer.apple.com/documentation/technotes/tn3126-inside-code-signing-hashes), [Electron single-instance API](https://www.electronjs.org/docs/latest/api/app), [launchctl](https://github.com/apple-oss-distributions/launchd/blob/main/man/launchctl.1) | Record the native full SHA256 code identity, target Quit through the profile's instance owner and select the GUI-session launch environment. |
| [Darwin ps rendering](https://github.com/apple-oss-distributions/adv_cmds/blob/main/ps/print.c), [Darwin strvis](https://github.com/apple-oss-distributions/Libc/blob/main/gen/FreeBSD/vis.c), [public libproc interface](https://github.com/apple-oss-distributions/xnu/blob/main/libsyscall/wrappers/libproc/libproc.h), [libproc implementation](https://github.com/apple-oss-distributions/xnu/blob/main/libsyscall/wrappers/libproc/libproc.c) | Human-readable command paths are escaped and cannot establish exact native paths. Observe raw paths through proc_pidpath; a zero result does not by itself prove process exit. |
| [GitHub runner images](https://github.com/actions/runner-images), [hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) | Explicit native `macos-15` arm64 and `macos-15-intel` x64 jobs. A workflow declaration is not execution evidence. |
| [Pinned native addon build](https://github.com/node-webrtc/node-webrtc/blob/75f1f55642d803ee558abd7f99b1915598ad21a0/CMakeLists.txt), [Mozilla CA conversion](https://curl.se/docs/caextract.html) | Native macOS linkage and C++ ABI must agree across the addon/libwebrtc boundary. CA data updates preserve TLS verification; the actual stock Mac bytes and native candidate still require trust trials. |
