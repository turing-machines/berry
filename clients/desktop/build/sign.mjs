import {createRequire} from 'node:module'
import {closeSync, lstatSync, openSync, readSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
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

export default async function signMac(options) {
  const require = createRequire(new URL('../package.json', import.meta.url))
  const {signAsync} = require('@electron/osx-sign')
  const prior = options.ignore === undefined ? [] : Array.isArray(options.ignore) ? options.ignore : [options.ignore]
  const project = fileURLToPath(new URL('../', import.meta.url))
  const perFile = options.optionsForFile
  // The pinned signer discovers all binary data, including fonts/WASM and
  // foreign prebuilds. Only Mach-O code and code bundles receive code signatures;
  // ordinary resources remain sealed by the containing bundle's envelope.
  await signAsync({...options,
    // Builder's per-file callback also carries its project-relative path. Keep
    // its policy and resolve that path before the SDK invokes native codesign.
    ...(perFile === undefined ? {} : {optionsForFile: file => {
      const selected = perFile(file) ?? {}
      return {...selected, entitlements: typeof selected.entitlements === 'string' ? resolve(project, selected.entitlements) : selected.entitlements}
    }}),
    ignore: file => prior.some(rule => typeof rule === 'function' ? rule(file) : !!file.match(rule)) || !macSigningObject(file)})
}

// The release owner runs the SDK in a bounded subprocess. This file is a build
// input and is excluded from the application archive.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin' || process.argv.length !== 3) throw new Error('Usage on macOS: node clients/desktop/build/sign.mjs <options.json>')
  const {optionsForFile, ...options} = JSON.parse(await readFile(process.argv[2], 'utf8'))
  if (!optionsForFile || typeof optionsForFile !== 'object' || Array.isArray(optionsForFile))
    throw new Error('The signing worker requires the explicit uniform SDK optionsForFile policy')
  await signMac({...options, optionsForFile: () => optionsForFile})
}
