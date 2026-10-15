import {execFileSync} from 'node:child_process'
import {lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {nativeDigest, sourceNative} from '../native.ts'

export const sourceArchiveDigest = '6393d7647f8a2bb91a1c13ec0d7d43932a9b7da2414e07a9a1a20eee44cd4759'
export const macosSourceArchive = Object.freeze({path: 'vendor/berry-webrtc-macos-20261015.tgz',
  sha256: '5a1579cd48255f16134767eb466c6136a234bb381a7929ca87d2de9297dc6a78'})

function ordinaryDestination(path: string): void {
  let stat: ReturnType<typeof lstatSync>
  try {stat = lstatSync(path)} catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    ordinaryDestination(dirname(path)); return
  }
  if (stat.isSymbolicLink() || realpathSync(path) !== resolve(path)
    || !(stat.isDirectory() || stat.isFile() && stat.nlink === 1))
    throw new Error('Native staging requires private ordinary destinations without linked files or directories')
}

/** Only a private distribution tree is a destination. Verify all selected
 * content before changing it; the historical build receipts remain intact. */
export function stageSourceNative(host: string, platform: string, arch: string, archive: string): void {
  const source = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
  host = realpathSync(host)
  if (host === source) throw new Error('Do not replace a shared source dependency; construct an isolated distribution')
  const digest = sourceNative[`${platform}-${arch}` as keyof typeof sourceNative]
  if (!digest) throw new Error('No qualified source native artifact exists for this target')
  const binary = join(host, `node_modules/@roamhq/wrtc-${platform}-${arch}/wrtc.node`)
  const component = join(host, 'components/webrtc'), records = join(component, 'native-build/selected')
  const receiptPath = join(records, 'build-receipt.json'), licensesPath = join(records, 'THIRD-PARTY-LICENSES.txt')
  const selectionPath = join(component, 'native-selection.json')
  for (const path of [binary, receiptPath, licensesPath, selectionPath]) ordinaryDestination(path)
  const target = realpathSync(binary), shared = relative(join(source, 'node_modules'), target)
  if (shared !== '..' && !shared.startsWith('..' + sep))
    throw new Error('Native staging requires a private ordinary dependency tree')
  // Refuse a nonexistent npm target rather than creating an unresolvable addon.
  readFileSync(binary)
  if (nativeDigest(readFileSync(archive)) !== (platform === 'darwin' ? macosSourceArchive.sha256 : sourceArchiveDigest))
    throw new Error('Native artifact archive does not match the reviewed source closure')
  const prefix = platform === 'darwin' ? `darwin-${arch}` : platform === 'win32' ? 'windows-x64' : 'linux-x64'
  const member = (name: string) => execFileSync('tar', ['-xzOf', archive, prefix + '/' + name], {maxBuffer: 67108864})
  const bytes = member('addon-out/wrtc.node'), receipt = member('build-receipt.json'), licenses = member('THIRD-PARTY-LICENSES.txt')
  if (nativeDigest(bytes) !== digest) throw new Error('Selected native binary does not match its reviewed digest')
  JSON.parse(receipt.toString('utf8'))
  mkdirSync(records, {recursive: true})
  writeFileSync(binary, bytes)
  writeFileSync(receiptPath, receipt)
  writeFileSync(licensesPath, licenses)
  writeFileSync(selectionPath, JSON.stringify({platform, arch, sha256: digest}) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [host, platform, arch, archive] = process.argv.slice(2)
  if (!host || !platform || !arch || !archive) throw new Error('Usage: node install.ts <isolated-distribution> <platform> <arch> <reviewed-archive>')
  stageSourceNative(host, platform, arch, archive)
}
