import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join} from 'node:path'

export const windowsNativeOriginal = 'ca5d94c351e2cff49df4aedb7b3a22f7e8aee19926d0b6bbe9e60689153196e7'
export const windowsNativeCorrected = '3b907070a8cb78aaf1f7a2c5cb63332bd6a8c4fe717e3e922f81da76851721ac'
export const nativeDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
// Preserve the exact non-Windows predecessor. Corrected Windows implementations
// cannot satisfy an already accepted Target for the defective prebuild.
export const nativeImplementation = process.platform === 'win32'
  ? '@roamhq/wrtc@0.10.0+berry.llvm149521.' + windowsNativeCorrected
  : '@roamhq/wrtc@0.10.0'

export function verifyWebRTCNative(): void {
  const native = createRequire(import.meta.url)
  native.resolve('@roamhq/wrtc')
  const entry = native.resolve(`@roamhq/wrtc-${process.platform}-${process.arch}`)
  if (process.platform === 'win32' && nativeDigest(readFileSync(join(dirname(entry), 'wrtc.node'))) !== windowsNativeCorrected)
    throw new Error('Windows WebRTC requires the qualified LLVM delay-load backport; rebuild the distribution before enabling this component')
}
