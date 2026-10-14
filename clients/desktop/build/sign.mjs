import {createRequire} from 'node:module'
import {closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, realpathSync, writeFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export function machOBinary(header) {
  if (header.length < 8) return false
  const magic = header.subarray(0, 4).toString('hex')
  if (['cffaedfe', 'feedfacf', 'cefaedfe', 'feedface'].includes(magic)) return true
  if (!['cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(magic)) return false
  const count = magic.startsWith('bf') || magic.startsWith('be') ? header.readUInt32LE(4) : header.readUInt32BE(4)
  // Java class files share CAFEBABE but their version is not a fat CPU count.
  return count >= 1 && count <= 16
}

export function macSigningObject(file) {
  const stat = lstatSync(file)
  if (stat.isDirectory()) return file.endsWith('.app') || file.endsWith('.framework')
  if (!stat.isFile() || stat.isSymbolicLink()) return false
  const descriptor = openSync(file, 'r'), header = Buffer.alloc(8)
  try {return machOBinary(header.subarray(0, readSync(descriptor, header)))}
  finally {closeSync(descriptor)}
}

function nativeSignature(app) {
  if (!app) return
  const host = join(realpathSync(app), 'Contents/Resources/runtime/host')
  const path = join(host, 'components/webrtc/native-selection.json')
  if (!existsSync(path)) return
  const ordinary = file => {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || realpathSync(file) !== file)
      throw new Error('Native signing requires private ordinary files inside the application')
  }
  ordinary(path)
  const original = readFileSync(path), selection = JSON.parse(original.toString('utf8'))
  const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)
    || Object.keys(selection).some(key => !['platform', 'arch', 'sha256', 'signedSha256'].includes(key))
    || selection.platform !== 'darwin' || selection.arch !== process.arch || !digest(selection.sha256)
    || selection.signedSha256 !== undefined && !digest(selection.signedSha256)) throw new Error('Invalid native signing selection')
  const binary = join(host, `node_modules/@roamhq/wrtc-darwin-${selection.arch}/wrtc.node`)
  ordinary(binary)
  const hash = () => createHash('sha256').update(readFileSync(binary)).digest('hex')
  // The runtime owns source acceptance; this owner pins those bytes across
  // signing and seals the resulting digest into the application's resources.
  if (!macSigningObject(binary) || hash() !== (selection.signedSha256 ?? selection.sha256))
    throw new Error('The selected native artifact changed before application signing')
  return () => {
    if (!readFileSync(path).equals(original)) throw new Error('The native selection changed during application signing')
    writeFileSync(path, JSON.stringify({...selection, signedSha256: hash()}) + '\n')
  }
}

export default async function signMac(options) {
  const require = createRequire(new URL('../package.json', import.meta.url))
  const {signAsync} = require('@electron/osx-sign')
  const prior = options.ignore === undefined ? [] : Array.isArray(options.ignore) ? options.ignore : [options.ignore]
  const project = fileURLToPath(new URL('../', import.meta.url))
  const perFile = options.optionsForFile
  const sealNative = nativeSignature(options.app)
  // The pinned signer discovers all binary data, including fonts/WASM and
  // foreign prebuilds. Only Mach-O code and code bundles receive code signatures;
  // ordinary resources remain sealed by the containing bundle's envelope.
  const policy = {...options,
    // Builder's per-file callback also carries its project-relative path. Keep
    // its policy and resolve that path before the SDK invokes native codesign.
    ...(perFile === undefined ? {} : {optionsForFile: file => {
      const selected = perFile(file) ?? {}
      return {...selected, entitlements: typeof selected.entitlements === 'string' ? resolve(project, selected.entitlements) : selected.entitlements}
    }}),
    ignore: file => prior.some(rule => typeof rule === 'function' ? rule(file) : !!file.match(rule)) || !macSigningObject(file)}
  await signAsync(policy)
  if (sealNative) {
    sealNative()
    // Preserve the signed native bytes and reseal their containing bundle.
    await signAsync({...policy, preAutoEntitlements: false, preEmbedProvisioningProfile: false,
      ignore: file => file !== options.app})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin' || process.argv.length !== 3) throw new Error('Usage on macOS: node clients/desktop/build/sign.mjs <options.json>')
  const {optionsForFile, ...options} = JSON.parse(await readFile(process.argv[2], 'utf8'))
  if (!optionsForFile || typeof optionsForFile !== 'object' || Array.isArray(optionsForFile))
    throw new Error('The signing worker requires the explicit uniform SDK optionsForFile policy')
  await signMac({...options, optionsForFile: () => optionsForFile})
}
