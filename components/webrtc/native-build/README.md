# Native TURN TLS source artifacts

The recipes prepare Linux x64, Windows x64 and native macOS dependency candidates. They never
edit a live dependency tree, machine selection or custody. Explicit distribution
construction can select the exact reviewed artifacts as described below.
Production activation remains a separate gate in [native-windows.md](../native-windows.md).

## Explicit distribution selection (2026-10-08)

Set `BERRY_WEBRTC_NATIVE_ARCHIVE` to the retained
`native-tls-candidates-2026-10-07.tar.gz` when running the ordinary
`npm run desktop:build -- win32 x64` or Linux x64 runtime build. Its SHA-256 is
`6393d7647f8a2bb91a1c13ec0d7d43932a9b7da2414e07a9a1a20eee44cd4759`.
CI must obtain that exact archive from its reviewed artifact store; no mutable
download or automatic rebuild can substitute different bytes.

`install.ts` verifies the archive and selected binary before writing into the
private distribution's ordinary npm tree. Shared source dependencies and linked
targets refuse. Build receipts and licenses are copied intact, including their
historical `acceptedForRuntime: false`; an explicit `native-selection.json` records
the subsequent distribution choice. That choice changes the implementation
identity to `@roamhq/wrtc@0.10.0+berry.source-tls.<sha256>`. Runtime verification
requires the exact selected host and binary. A source binary without its selection,
an unknown selection or mismatching bytes cannot use a predecessor identity.
Windows source artifacts bypass the old PE backport because their linker already
contains the correction. Without this explicit input the earlier build path remains.

The isolated Linux distribution check in
`artifacts/webrtc-native/distribution-check-xfQxlp/acceptance.json` passed initial
codec observations, peer construction/release and substituted-binary refusal;
the shared dependency hash stayed unchanged. This check verifies distribution
selection, not a new physical, WAN, long-call or Windows artifact acceptance.

This is the current Node-side WebRTC endpoint, separate from Electron's embedded
client engine. Gemini Live itself uses WSS/PCM. A local PCM bridge is a possible
alternative, not an implemented replacement; the
[transport review](../../../docs/CAPABILITY_COMPOSITION.md#desktop-engine-and-machine-transport-review-2026-10-07)
records the existing AudioIO boundary and deployment tradeoffs. Qualification of
this dependency does not make it mandatory for every desktop or model session.

The published M106 addon has a static CA store without ISRG roots. The candidate
keeps the pinned addon and WebRTC sources and replaces the generated
`rtc_base/ssl_roots.h` with a reviewed Mozilla bundle. No verification callback,
hostname check or certificate error policy is changed. `roots.ts` verifies the
entire input digest and certificate count, rejects non-CA/duplicate entries and
emits the existing upstream store interface without obsolete OpenSSL `-C`.

[inputs.json](inputs.json) pins the sources, archive hashes, compiler, GN, Node
headers, addon API and CA input. The public bundle has 121 roots, including ISRG
X1 and X2. Its MPL-2.0 license is retained. This is the [curl conversion of Mozilla
CA data](https://curl.se/docs/caextract.html), which does not carry Firefox's
additional name constraints; it is not a claim to implement browser trust policy.
The upstream [generator](https://webrtc.googlesource.com/src/+/17f085c1d7f6f0cad9e6041aa55a22594925eca5/tools_webrtc/sslroots/generate_sslroots.py)
already supports this input family. The [addon build](https://github.com/node-webrtc/node-webrtc/blob/75f1f55642d803ee558abd7f99b1915598ad21a0/CMakeLists.txt)
and [WebRTC prerequisites](https://webrtc.googlesource.com/src/+/main/docs/native-code/development/prerequisite-sw/)
remain the upstream references.

## Preparation and build

Use a private build directory, about 8 GB free disk space, Node 24, Python 3,
Git, pkg-config and the exact CMake/Ninja versions in the input record. The local
qualification used Python wheels `cmake==3.31.6` and `ninja==1.11.1.4`, installed
with `pip --target` inside the build directory; no system tool installation was
needed. The wheel's Ninja reports `1.11.1.git.kitware.jobserver-1`.

Prepare this layout. Download only through verified HTTPS and retain the original
archives; the build refuses mismatching bytes or changed extracted addon/API/Node
header files. Use the input JSON values rather than mutable branch names.

| Path under the prepared directory | Contents |
| --- | --- |
| `addon-source.tar.gz` | GitHub codeload archive of the exact addon commit |
| `addon/` | That archive with its top-level directory stripped |
| `depot_tools/` | Git checkout at the pinned depot-tools commit |
| `webrtc/src/` | WebRTC at the pinned commit, dependencies synchronized below |
| `cacert.pem` | Exact dated CA bundle |
| `node-headers.tar.gz`, `node-v24.21.0/` | Exact official Node headers archive and extraction |
| `node-addon-api.tgz` | `https://registry.npmjs.org/node-addon-api/-/node-addon-api-7.0.0.tgz` |
| `addon-deps/node_modules/node-addon-api/` | That archive with its `package/` prefix stripped |

In `webrtc/`, with the pinned depot tools on PATH and `DEPOT_TOOLS_UPDATE=0`:

```sh
gclient config --unmanaged --spec 'solutions=[{"name":"src","url":"https://webrtc.googlesource.com/src.git"}]'
gclient sync --shallow --no-history --nohooks -r src@17f085c1d7f6f0cad9e6041aa55a22594925eca5 -j 4
cd src
python3 tools/clang/scripts/update.py
python3 build/linux/sysroot_scripts/install-sysroot.py --arch=amd64
cd build/util
python3 lastchange.py -o LASTCHANGE
```

This host used the depot-tools documented `VPYTHON_BYPASS` value
`manually managed python not supported by chrome operations` with Python 3.10.
The recipe records this environment explicitly; it does not claim Google's
managed Python environment. The pinned DEPS select the downloaded Clang 16
toolchain and Debian bullseye sysroot. `build-linux.py` verifies the actual
compiler and GN hashes, generates the roots, builds libwebrtc and links the
addon through [CMakeLists.txt](CMakeLists.txt). This Linux profile uses libstdc++
consistently in both builds; it is not the Windows libc++ profile.

From Berry's repository root, with pkg-config available on PATH:

```sh
python3 components/webrtc/native-build/build-linux.py /absolute/prepared \
  --cmake /absolute/cmake --ninja /absolute/ninja --jobs 4
```

The output is `addon-out/wrtc.node`, `build-receipt.json`,
`dependency-revisions.txt`, `THIRD-PARTY-LICENSES.txt` and per-step build logs.
Retain the original archives, public CA input, generated header, source checkouts
and recipe with the candidate. The receipt explicitly says
`acceptedForRuntime: false`. Reusing this build directory reproduced the same
binary digest; this is not an independent clean-build reproducibility witness or
qualification of other Linux distributions and architectures.

## Qualification

`webrtc-native-tls` is an ordinary isolated evaluation with no model inference.
Its JSON input names `sdk` (the actual SDK `lib/index.js`), `binary`, `sha256`,
`endpoint`, `wrongHostnameEndpoint` and `expectedRelayAddress`. The wrong hostname
must use the same public listener's IP and port. Use a separate SDK directory
with the candidate at its standard `build-linux-x64/wrtc.node` path. The child
checks that precisely this binary was loaded and refuses SDK fallback. Supply
`BERRY_TURN_TEST_ISSUER` through the protected environment described in the
[TURN deployment handoff](../../../deploy/turn/README.md), never JSON or argv.

```sh
npm run eval -- run evals/scenarios/webrtc-native-tls.ts \
  --input /absolute/tls-input.json --resource turn-native-trust
```

The positive case must obtain a public relay candidate whose native statistics
report TLS. The hostname case must refuse candidates. An isolated self-signed
TLS listener must observe the native client's unknown-CA alert before handshake
completion or application data. All original peers must close and processes exit.
The published binary remains a retained failing control.

Media acceptance uses a captured Berry source and a private dependency tree, with
the candidate digest in that source's native implementation identity and checked
before loading. Do not hot-replace a shared node_modules binary or attribute a
candidate to the published predecessor's Target. Run the ordinary `client-audio`
profiles with both peers explicitly using TLS, then UDP, TCP and trial-owned
relay loss. `gemini-conversation` exercises the controlled SDK/audio attachment;
it makes no paid Gemini request. These profiles are distinct from the real
provider and thirty-minute WAN gates.

The 2026-10-07 Linux x64 candidate is
`a984c0d5f9f922e2da79d9695f25edddc826af3b977b83e75fe63f124429a01e`.
The exact build is retained under `artifacts/webrtc-native/tls-2026-10-07/`;
the media source/dependencies are under `artifacts/webrtc-native/media-4RUwgv/`.
The acceptance record and evidence limits are maintained in
[Capability composition](../../../docs/CAPABILITY_COMPOSITION.md#linux-native-turn-tls-candidate-2026-10-07).
No replacement Windows artifact or production activation follows from this
Linux witness. Windows needs a complete source build with its SDK and corrected
delay-load linker, exact native identity, trust refusals and packaged media and
playout acceptance. The existing qualified Windows installation remains valid
only for its recorded transport profiles.

## Windows cross-build and qualification (2026-10-07)

The Windows candidate is now built and qualified for the narrow profiles below.
It does not change the historical Linux evidence or admit a new production
implementation. [Chromium supports Linux-to-Windows cross-compilation](https://chromium.googlesource.com/chromium/src/+/main/docs/win_cross.md);
the recipe uses an explicitly prepared Microsoft SDK and CRT rather than the
Google-internal toolchain service. No compiler or SDK was installed globally.

Use `build-windows.py PREPARED --shared SHARED --cmake CMAKE --ninja NINJA --jobs 4`.
`SHARED` is the prepared input layout above, including the pinned Clang 16 host
toolchain and Linux sysroot. The recipe reads it without changing the Linux
source or artifact. Prepare a separate Windows WebRTC checkout with the same
source/depot-tools pins and `.gclient` `target_os=["win"]`, using the same
`gclient sync --nohooks` command. The host sysroot is also needed by GN's host
toolchain; it may be linked to the retained shared sysroot.

The Windows prepared directory additionally contains:

| Path | Pinned preparation |
| --- | --- |
| `sdk/` | Microsoft CRT `14.29.16.10`, SDK `10.0.22621`, x64 and x86 headers/libraries |
| `xwin-cache/dl/` | Retained VS 16 channel/package manifests and original downloaded payloads |
| `lld-21.deb`, `libllvm21.deb`, `lld/` | Official LLVM Jammy 21.1.8 packages, extracted privately with `dpkg-deb -x` |
| `node.lib` | Official Node 24.21.0 Windows x64 import library |
| `cmake-js.tgz`, `win_delay_load_hook.cc` | CMake.js 7.3.0 archive and its unchanged `package/lib/cpp/win_delay_load_hook.cc` |

All input hashes, the complete compiler/SDK file inventories and dependency
revisions are pinned in `inputs.json`. Use [xwin 0.10.0](https://github.com/Jake-Shadle/xwin/releases/tag/0.10.0)
with the retained channel manifest, `--accept-license --arch x86_64,x86`, then
`splat --preserve-ms-arch-notation --use-winsysroot-style --output PREPARED/sdk`.
The VS channel URL is mutable: retain the exact reviewed manifest and package
payloads in the protected build cache instead of treating a current channel as
the same input. Two additional relative SDK aliases are required on a case-sensitive
host: `um/windows.graphics.directX.direct3d11.interop.h` and
`winrt/windows.graphics.directX.direct3d11.h`, each pointing to its lowercase
filename under `Windows Kits/10/Include/10.0.22621`. The recipe verifies their
exact inventory before generating the two `SetEnv` files.

`windows/cross-toolchain.patch` fixes the old explicit-SDK runtime-directory
argument type and detects the actual `clang-cl` executable on a non-Windows host.
`windows/sigslot-msvc-abi.patch` selects sigslot's existing 24-byte MSVC member
pointer storage for Clang's Microsoft ABI too. Both size assertions remain.
The addon upstream also documents this [Windows storage requirement](https://github.com/node-webrtc/node-webrtc/blob/1752376a389878b10e926a6ce28da87fc73de6bb/docs/build-from-source-windows.md).
The Microsoft [member-pointer contract](https://learn.microsoft.com/en-us/cpp/preprocessor/pointers-to-members?view=msvc-170)
explains the inheritance-dependent representation. Apply the same header to
libwebrtc and the addon; changing only one side would change their shared layout.
No Abseil assertion is removed. Both builds use WebRTC's pinned libc++ and its
ABI settings; the retained unsuccessful system-STL attempt is not the final build.

The final addon is linked by LLD 21.1.8, which contains the upstream
[delay-load ABI correction](https://github.com/llvm/llvm-project/pull/149521).
It does not apply the old PE-byte backport. WebRTC precedes Node's import library
in link order; the retained import report has only Node-API/libuv symbols from
Node, without importing its competing OpenSSL implementation. The receipt retains
the CA header, recipe/patch/compiler/SDK hashes and licenses. A deliberately changed
SDK header was refused before compilation. Rebuilding the prepared inputs retained
the candidate digest; independent clean-build or relocation reproducibility is
not claimed.

Windows candidate: `234b7f2993c778ed88f5b0d11005c071b23cba64d02fef9f0c1a9cf201b4b9cb`
(15,485,440 bytes), under `artifacts/webrtc-native/windows-2026-10-07/addon-out/`.
Its receipt still says `acceptedForRuntime: false`. The isolated packaged candidate
is under `artifacts/webrtc-native/windows-media-R4e4AV/`; its exact native identity
and build-time copy are confined to that source snapshot. The ordinary component,
dependency tree and user's installed application still select their predecessors.

`webrtc-native-tls-windows` uses `DesktopDriver`/`DesktopSession`, an independent
profile and Windows Job Object ownership. It accepts the same public input fields
as the Linux trust witness, with `--desktop` and `--windows-node`. Only the issuer
enters the protected evaluator environment. It checks the first audio capability
report, exact loaded bytes, native public TLS and both trust refusals, then joins
each original child. The predecessor is retained as a failing trust control.
`client-audio-windows` accepts `externalRelay` and `expectedRelayAddress` to require
both nominated relay candidates and the requested browser-to-relay protocol.
`webrtc-playout-windows` accepts those same fields and independently decodes its
retained receiver recording; successful RTP counters alone cannot pass it.

The candidate passed trust, packaged TLS/UDP/TCP media, local streaming playout
and TLS streaming playout. Exact source, distribution and evidence identities
are in [Capability composition](../../../docs/CAPABILITY_COMPOSITION.md#windows-native-turn-tls-candidate-2026-10-07).
These short profiles do not certify physical acoustics, every network route,
production activation or thirty-minute operation. The CI owner must retain the
reviewed artifact and inputs, publish only reviewed hashes through the existing
native identity/verification owner, perform ordinary component compatibility
review and keep failed trials. Rebuilding different bytes requires qualification;
matching an npm version is insufficient.

## Native macOS candidate preparation (2026-10-14)

The locked `@roamhq/wrtc-darwin-x64@0.10.0` and
`@roamhq/wrtc-darwin-arm64@0.10.0` archives were downloaded and their npm SHA-512
integrities verified. Static inspection finds 14 of the current bundle's 121 DER
roots in each addon, and neither ISRG Root X1 nor X2. This does not execute either
Mach-O or replace a native trust witness. The archive and binary hashes, root
input and inspection limits are retained in
`artifacts/macos-webrtc-preparation-20261014/published-native-research.json`.

`build-macos.py` prepares the same pinned source/CA change with an explicit system
libc++ profile on both sides of the C++ boundary, the downloaded pinned-source
Clang, the selected native SDK and a macOS 13.5 deployment target. The separate
[macOS CMake target](macos/CMakeLists.txt) links the native frameworks required by
the upstream addon and WebRTC targets. No layout assertion or TLS verification
policy is removed. This recipe has **not been compiled on a Mac**.

Use a native Python interpreter, native Node 24.21.0 and **full Xcode**, not only
the Command Line Tools: this pinned GN owner invokes `xcodebuild` to identify the
SDK. Prepare a separate directory outside the live Berry repository using the
same archive layout above. Do not edit a retained Linux/Windows qualification.
Prepare a native WebRTC checkout at the pinned commit with the pinned depot tools:

```sh
gclient config --unmanaged --spec 'solutions=[{"name":"src","url":"https://webrtc.googlesource.com/src.git"}]'
gclient sync --shallow --no-history --nohooks -r src@17f085c1d7f6f0cad9e6041aa55a22594925eca5 -j 4
cd src
python3 tools/clang/scripts/update.py
cd build/util
python3 lastchange.py -o LASTCHANGE
```

Use the existing explicit `DEPOT_TOOLS_UPDATE=0` and documented `VPYTHON_BYPASS`
setting from preparation above. Supply private CMake 3.31.6 and Ninja
1.11.1.git.kitware.jobserver-1 executables. The source/headers/addon API/CA
archives must match `inputs.json`; Node's header archive is shared across targets.
Because there are no qualified native Mac toolchain/dependency hashes yet, first
capture the actual inputs, then build from exactly that capture:

```sh
npm run workload -- python3 components/webrtc/native-build/build-macos.py /absolute/prepared \
  --cmake /absolute/cmake --ninja /absolute/ninja \
  --capture-inputs /absolute/prepared/macos-inputs.json
npm run workload -- python3 components/webrtc/native-build/build-macos.py /absolute/prepared \
  --cmake /absolute/cmake --ninja /absolute/ninja \
  --inputs /absolute/prepared/macos-inputs.json --jobs 4
```

Capture checks source archives/extractions and pinned checkout cleanliness. It
records complete dependency revisions, compiler-tree and SDK inventories,
executable bytes, selected Xcode/SDK and native Node/Python versions. Build
rechecks those inputs before generation. External SDK/tool links refuse rather
than admitting uncaptured source. Logs use exclusive creation; preserve an
original failure and start a new prepared attempt instead of overwriting it.
Compilation has bounded waits and owns/cancels its original process group.
SDK paths use [GN's own string rules](https://gn.googlesource.com/gn/+/main/docs/language.md#strings),
preserving Unicode, literal dollar signs, quotes and backslashes instead of
passing JSON escapes or admitting variable expansion.
After preparing native GN, its parser witness can run without compiling WebRTC:

```sh
BERRY_WEBRTC_GN=/absolute/prepared/webrtc/src/buildtools/mac/gn \
  npm run check -- tests/webrtc-macos-build.test.ts
```

That witness generates a private GN project and checks exact file bytes for
Unicode and special characters, with JSON escaping retained as a negative
control. It is skipped when no explicit GN executable is supplied, and does not
qualify the Mac compiler, SDK or addon.

The output and license receipt stay in the prepared directory and say
`acceptedForRuntime: false`. Neither capture nor compilation publishes a reviewed
hash, modifies the shared dependency or makes it selectable by `install.ts`.
Native ABI/load, public TURN TLS, wrong-hostname and unknown-CA refusals, media,
playout and signed-package qualification remain required for each architecture.
Signing changes Mach-O bytes: capture the final signed addon's digest in native
qualification too. The ordinary Darwin runtime now uses that actual digest for
its implementation identity, rechecks it before opening a use and passes it to
the worker for comparison before entering the native SDK loader. That identity
is provenance, not publisher trust or transport qualification.
