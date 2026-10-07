# Windows native loading correction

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
