import {createHash} from 'node:crypto'
import {existsSync, readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join} from 'node:path'
import {hasKeys} from '../../utils/object.ts'

export const windowsNativeOriginal = 'ca5d94c351e2cff49df4aedb7b3a22f7e8aee19926d0b6bbe9e60689153196e7'
export const windowsNativeCorrected = '3b907070a8cb78aaf1f7a2c5cb63332bd6a8c4fe717e3e922f81da76851721ac'
export const nativeDigest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const sourceNative = Object.freeze({
  'linux-x64': 'a984c0d5f9f922e2da79d9695f25edddc826af3b977b83e75fe63f124429a01e',
  'win32-x64': '234b7f2993c778ed88f5b0d11005c071b23cba64d02fef9f0c1a9cf201b4b9cb',
})
// Distribution construction selects exact reviewed bytes. It never changes a
// running dependency tree or aliases the selected build to its predecessor.
const selectionPath = new URL('./native-selection.json', import.meta.url)
const selection = existsSync(selectionPath) ? JSON.parse(readFileSync(selectionPath, 'utf8')) as {platform: string; arch: string; sha256: string} : undefined
if (selection !== undefined && (!selection || typeof selection !== 'object' || Array.isArray(selection)
  || !hasKeys(selection, ['arch', 'platform', 'sha256'])
  || selection.platform !== process.platform || selection.arch !== process.arch
  || sourceNative[`${selection.platform}-${selection.arch}` as keyof typeof sourceNative] !== selection.sha256))
  throw new Error('The selected native WebRTC distribution does not match this host or a reviewed source artifact')
// Preserve the exact non-Windows predecessor. Corrected Windows implementations
// cannot satisfy an already accepted Target for the defective prebuild.
export const nativeImplementation = selection ? '@roamhq/wrtc@0.10.0+berry.source-tls.' + selection.sha256 : process.platform === 'win32'
  ? '@roamhq/wrtc@0.10.0+berry.llvm149521.' + windowsNativeCorrected
  : '@roamhq/wrtc@0.10.0'

export function verifyWebRTCNative(): void {
  const native = createRequire(import.meta.url)
  native.resolve('@roamhq/wrtc')
  const entry = native.resolve(`@roamhq/wrtc-${process.platform}-${process.arch}`)
  const observed = nativeDigest(readFileSync(join(dirname(entry), 'wrtc.node')))
  if (selection) {
    if (observed !== selection.sha256) throw new Error('Native WebRTC bytes do not match the original distribution selection')
    return
  }
  if ((Object.values(sourceNative) as readonly string[]).includes(observed)) throw new Error('A source native artifact requires its explicit distribution selection')
  if (process.platform === 'win32' && observed !== windowsNativeCorrected)
    throw new Error('Windows WebRTC requires the qualified LLVM delay-load backport; rebuild the distribution before enabling this component')
}
