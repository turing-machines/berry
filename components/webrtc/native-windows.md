# Windows native loading correction

The separate TURN TLS trust limitation and required cross-platform rebuild are
recorded at the end of this document. The LLVM correction below does not update
the native certificate store.

Revision 5 qualifies a separately identified Windows x64 implementation of
`@roamhq/wrtc@0.10.0`. The published binary's LLVM delay-load thunk stores XMM0
and XMM1 inside the 32-byte shadow space reserved for `__delayLoadHelper2`.
Windows may overwrite this space. The first `napi_create_double` consequently
receives a corrupted argument; the first Opus capability rate was subnormal in
independent Node 22.23.3 and 24.21.0 processes. Changing the first queried RTP
direction does not fix the ABI violation.

The upstream correction is [LLVM PR 149521](https://github.com/llvm/llvm-project/pull/149521),
merged on July 28, 2025. The backport uses the complete `tailMergeX64` and
`tailMergeUnwindInfoX64` from
[LLVM 21.1.0 DLL.cpp](https://github.com/llvm/llvm-project/blob/llvmorg-21.1.0/lld/COFF/DLL.cpp).
Microsoft's [x64 calling convention](https://learn.microsoft.com/en-us/cpp/build/x64-calling-convention)
defines the shadow-space and register-preservation requirements. LLVM's license
and exceptions are retained in `LICENSE-LLVM.txt`.

## Reproducible build boundary

`build.ts` performs a deterministic build-time backport to one exact unsigned
prebuild. It is not a generic PE patcher, runtime hook or capability workaround.
The SDK and libwebrtc media implementation remain vendor code. No codec value is
substituted, no preliminary capability call is discarded and no inference is
replayed. The input npm binary remains governed by its original lockfile
integrity; the generated distribution records the corrected bytes in its normal
desktop manifest.

| Artifact | SHA-256 |
| --- | --- |
| Published Windows x64 prebuild | `ca5d94c351e2cff49df4aedb7b3a22f7e8aee19926d0b6bbe9e60689153196e7` |
| Berry LLVM backport | `3b907070a8cb78aaf1f7a2c5cb63332bd6a8c4fe717e3e922f81da76851721ac` |

The complete input hash is checked before any modification. The complete output
hash is checked before writing. Unknown inputs fail, including a different
upstream build with the same npm version. Reprocessing the exact qualified output
is a no-op. Only the disposable desktop staging dependency is modified by the
normal build; the user's installed machine and the workspace dependency are not.

The pinned file has its final `.text` thunk at RVA `0xc73282`, file offset
`0xc72682`. LLVM's 119-byte replacement ends at RVA `0xc732f9`, within existing
INT3 alignment padding. `.text` VirtualSize and the final `.pdata` end address
are updated. The original delay descriptor (`0xde2758`) and helper (`0xc34e18`)
are retained through recalculated relative displacements. The exclusively
referenced unwind record at RVA `0xd975fc` is replaced with LLVM's corresponding
record. Section addresses, file length, import slots, relocation sites and all
media code are unchanged. Both disassembly and unwind decoding are inspectable
with standard PE tools.

`native.ts` verifies the corrected file before component publication and again
before child-process loading. Startup never repairs dependencies. A Windows
development checkout can explicitly prepare its private dependency with:

```sh
node components/webrtc/build.ts node_modules/@roamhq/wrtc-win32-x64/wrtc.node
```

The corrected digest participates in Windows resource/Tool identity. The
defective predecessor cannot be resolved as this implementation; ordinary
component update/review is required. Non-Windows identities retain their exact
predecessor formula. Neither accepted History nor grants are rewritten.

## Acceptance and removal

`client-audio-windows` requires byte equality between the captured WebRTC source
and the pinned distribution, the corrected native digest, the original worker's
readiness and the very first SDK capability report. The full packaged-renderer
journey then uses synthetic capture, native RTP in both directions, mute, end
and confirmed release through normal account admission in a private profile.
An initialization probe alone cannot satisfy that gate. Earlier failures remain
in their original trials; evidence is recorded in Capability composition.

Remove this backport when an upstream prebuild with a corrected loader passes
the same acceptance and explicit implementation compatibility review. Do not
accept arbitrary bytes merely because they report plausible capabilities.
Physical acoustics, other CPU architectures, macOS and WAN remain separate
qualification boundaries.

## TURN TLS trust follow-up (2026-10-07)

The current public package remains `@roamhq/wrtc@0.10.0`, published from
`75f1f55642d803ee558abd7f99b1915598ad21a0`. Its
[build declaration](https://github.com/node-webrtc/node-webrtc/blob/75f1f55642d803ee558abd7f99b1915598ad21a0/CMakeLists.txt)
selects M106, branch 5249. That branch resolves to WebRTC
`17f085c1d7f6f0cad9e6041aa55a22594925eca5` in this audit.
The newer repository head `1752376a389878b10e926a6ce28da87fc73de6bb` selects M114,
but is not a new qualified published prebuild. Its bundled roots also omit ISRG.
An npm update or changing the branch label alone is not the demonstrated repair.

The native [OpenSSL utility](https://webrtc.googlesource.com/src/+/17f085c1d7f6f0cad9e6041aa55a22594925eca5/rtc_base/openssl_utility.cc)
loads the static `ssl_roots.h` arrays into its own trust store. Node's CA settings
do not change that store. The upstream
[root generator](https://webrtc.googlesource.com/src/+/17f085c1d7f6f0cad9e6041aa55a22594925eca5/tools_webrtc/sslroots/generate_sslroots.py)
supports a Mozilla CA input as an alternative to the Google-specific bundle.
Its historical OpenSSL `-C` conversion also needs review against modern build
tools; generating source is not evidence that a rebuilt native library works.

The next native artifact must therefore have a pinned source/toolchain and an
explicit reviewed public CA input, with original licenses, input hashes and
generated source retained. Build Linux and Windows binaries from that source;
Windows must retain a correct delay-load ABI. Publish their exact hashes through
the existing native verification and Resource implementation identity, using
ordinary component review. Do not patch certificate bytes in the installed
binary, accept arbitrary same-version prebuilds or relax verification.

Acceptance must include authenticated TURN TLS to the staging endpoint on both
hosts, refusal of an untrusted chain and wrong hostname, packaged Windows media
and playout, and the existing UDP/TCP/loss witnesses. It must exercise the native
library: OpenSSL or browser success alone cannot qualify it. This source audit
does not provide those artifacts; the current Windows environment has no native
compiler/SDK toolchain, and no replacement binary is admitted by this change.
The explicit native-TCP/browser-TLS staging selection remains a separate supported
route, not an automatic fallback from failed native TLS.

The subsequent [Linux candidate](native-build/README.md) implements the pinned
source build and CA regeneration. Candidate
`a984c0d5f9f922e2da79d9695f25edddc826af3b977b83e75fe63f124429a01e` passed native
public TURN TLS, hostname and untrusted-chain refusal, actual client media over
TLS/UDP/TCP, local relay loss and the controlled Gemini attachment on Linux x64.
Its full records are linked from that build guide. It is not selected by this
component's ordinary runtime, not a replacement Windows binary, and not evidence
of thirty-minute stability. The earlier source audit's lack of an artifact is
superseded only for this explicitly identified Linux candidate.

The subsequent [Windows cross-build](native-build/README.md#windows-cross-build-and-qualification-2026-10-07)
produced candidate
`234b7f2993c778ed88f5b0d11005c071b23cba64d02fef9f0c1a9cf201b4b9cb`.
It passed native trust refusals and public TURN TLS, packaged Windows TLS/UDP/TCP
media, and independently decoded local/TLS streaming playout. It uses a complete
source build and corrected LLD, not this document's earlier PE-byte backport.
The ordinary runtime and installed application still use their predecessors;
the exact new native identity is confined to the isolated candidate distribution.
Capability composition's Windows candidate record retains all source, artifact,
positive/control and regrading identities. These short results do not qualify
production activation or sustained operation on an independent network route.
