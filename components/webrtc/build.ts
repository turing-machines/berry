import {readFileSync, writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {nativeDigest, windowsNativeOriginal, windowsNativeCorrected} from './native.ts'

// Build-time backport of LLVM #149521 to the exact published 0.10.0 x64
// prebuild. Its final .text thunk saves XMM arguments in the callee's shadow
// space. Use LLVM 21.1.0's corrected thunk and unwind record, including its
// original argument preservation. No codec values or media code are changed.
// See native-windows.md for source, offsets, provenance and removal criteria.
export function correctWindowsNative(original: Buffer): Buffer {
  if (nativeDigest(original) !== windowsNativeOriginal) throw new Error('Unrecognized Windows WebRTC prebuild; the LLVM backport requires the exact reviewed input')
  const bytes = Buffer.from(original)
  // LLVM's tailMergeX64, Apache-2.0 WITH LLVM-exception; see LICENSE-LLVM.txt.
  const thunk = Buffer.from([
    0x48, 0x89, 0x4c, 0x24, 0x08,             // mov [rsp+08h], rcx
    0x48, 0x89, 0x54, 0x24, 0x10,             // mov [rsp+10h], rdx
    0x4c, 0x89, 0x44, 0x24, 0x18,             // mov [rsp+18h], r8
    0x4c, 0x89, 0x4c, 0x24, 0x20,             // mov [rsp+20h], r9
    0x48, 0x83, 0xec, 0x68,                   // sub rsp, 68h
    0x66, 0x0f, 0x7f, 0x44, 0x24, 0x20,       // movdqa [rsp+20h], xmm0
    0x66, 0x0f, 0x7f, 0x4c, 0x24, 0x30,       // movdqa [rsp+30h], xmm1
    0x66, 0x0f, 0x7f, 0x54, 0x24, 0x40,       // movdqa [rsp+40h], xmm2
    0x66, 0x0f, 0x7f, 0x5c, 0x24, 0x50,       // movdqa [rsp+50h], xmm3
    0x48, 0x8b, 0xd0,                         // mov rdx, rax
    0x48, 0x8d, 0x0d, 0, 0, 0, 0,             // lea rcx, delay descriptor
    0xe8, 0, 0, 0, 0,                         // call __delayLoadHelper2
    0x66, 0x0f, 0x6f, 0x44, 0x24, 0x20,       // movdqa xmm0, [rsp+20h]
    0x66, 0x0f, 0x6f, 0x4c, 0x24, 0x30,       // movdqa xmm1, [rsp+30h]
    0x66, 0x0f, 0x6f, 0x54, 0x24, 0x40,       // movdqa xmm2, [rsp+40h]
    0x66, 0x0f, 0x6f, 0x5c, 0x24, 0x50,       // movdqa xmm3, [rsp+50h]
    0x48, 0x8b, 0x4c, 0x24, 0x70,             // mov rcx, [rsp+70h]
    0x48, 0x8b, 0x54, 0x24, 0x78,             // mov rdx, [rsp+78h]
    0x4c, 0x8b, 0x84, 0x24, 0x80, 0, 0, 0,    // mov r8, [rsp+80h]
    0x4c, 0x8b, 0x8c, 0x24, 0x88, 0, 0, 0,    // mov r9, [rsp+88h]
    0x48, 0x83, 0xc4, 0x68,                   // add rsp, 68h
    0xff, 0xe0,                               // jmp rax
  ])
  const rva = 0xc73282, offset = 0xc72682
  thunk.writeInt32LE(0xde2758 - rva - 58, 54)
  thunk.writeInt32LE(0xc34e18 - rva - 63, 59)
  // The thunk is last in .text; its growth fits existing INT3 file alignment
  // padding. Section addresses, relocation sites and all import thunks remain.
  thunk.copy(bytes, offset)
  bytes.writeUInt32LE(rva + thunk.length - 0x1000, 0x188) // .text VirtualSize
  bytes.writeUInt32LE(rva + thunk.length, 0xecd968) // final RUNTIME_FUNCTION.EndAddress
  // This unwind record has exactly one .pdata reference in the pinned input.
  bytes.fill(0, 0xd95dfc, 0xd95e0a)
  Buffer.from([1, 0x18, 1, 0, 0x18, 0xc2, 0, 0]).copy(bytes, 0xd95dfc)
  return bytes
}

export function buildWindowsWebRTC(path: string): void {
  const original = readFileSync(path)
  if (nativeDigest(original) === windowsNativeCorrected) return
  const corrected = correctWindowsNative(original)
  if (nativeDigest(corrected) !== windowsNativeCorrected) throw new Error('Windows WebRTC backport output does not match the qualified artifact')
  writeFileSync(path, corrected)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('Usage: node components/webrtc/build.ts <staged @roamhq/wrtc-win32-x64/wrtc.node>')
  buildWindowsWebRTC(process.argv[2])
}
