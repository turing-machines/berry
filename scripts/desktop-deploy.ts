import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import {desktopManifest as manifestName, desktopPending as pendingName, desktopTransfer as transferName} from '../clients/desktop/deployment.ts'

const reserved = [manifestName, manifestName + '.tmp', pendingName, pendingName + '.tmp', transferName]

function manifest(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([file, hash]) =>
    reserved.includes(file) || file.includes('\\') || file.includes(':') || file.includes('\0')
    || file.split('/').some(part => !part || part === '.' || part === '..')
    || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) throw new Error('Invalid desktop deployment manifest')
  return value as Record<string, string>
}

function safePath(root: string, relative: string, checked?: Set<string>): string {
  let current = root
  for (const part of relative.split('/')) {
    current = join(current, part)
    if (checked?.has(current)) continue
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('Desktop deployment cannot traverse symbolic links')
    checked?.add(current)
  }
  return current
}

function hashFile(file: string, buffer = Buffer.allocUnsafe(1024 * 1024)): string {
  const handle = openSync(file, 'r'), hash = createHash('sha256')
  try {
    for (;;) {
      const length = readSync(handle, buffer)
      if (!length) return hash.digest('hex')
      hash.update(buffer.subarray(0, length))
    }
  } finally { closeSync(handle) }
}

// Run once on the local completed build, never by traversing the installation.
export function writeDesktopManifest(source: string): void {
  const files: Record<string, string> = Object.create(null)
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const visit = (directory: string) => {
    for (const entry of readdirSync(join(source, directory), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const file = directory ? `${directory}/${entry.name}` : entry.name
      if (file === manifestName || file === manifestName + '.tmp') continue
      if (reserved.includes(file)) throw new Error('Desktop build contains an unfinished deployment')
      if (entry.isSymbolicLink()) throw new Error(`Desktop source cannot contain symbolic links: ${file}`)
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) files[file] = hashFile(join(source, file), buffer)
      else throw new Error('Unexpected desktop distribution entry')
    }
  }
  visit(''); manifest(files)
  if (!files['Berry.exe'] || !files['resources/app.asar']) throw new Error('Desktop distribution is incomplete')
  const path = safePath(source, manifestName), temporary = safePath(source, manifestName + '.tmp')
  writeFileSync(temporary, JSON.stringify(files))
  renameSync(temporary, path)
}

// The destination manifest is the last successful deployment receipt, not a
// filesystem integrity scan. Read payload files only when their build changed.
export function deployDesktop(source: string, destination: string, replace = false, candidate?: string,
  materialize: (source: string, destination: string) => void = copyFileSync): number {
  source = resolve(source); destination = resolve(destination)
  if (source === destination || source.startsWith(destination + sep) || destination.startsWith(source + sep)) throw new Error('Desktop paths must be separate')
  for (const root of [source, destination]) {
    if (existsSync(root) && lstatSync(root).isSymbolicLink()) throw new Error('Desktop path cannot be a symbolic link')
  }
  const content = readFileSync(safePath(source, manifestName), 'utf8')
  if (candidate !== undefined && candidate !== 'sha256:' + createHash('sha256').update(content).digest('hex'))
    throw new Error('Desktop candidate changed after compatibility inspection')
  const files = manifest(JSON.parse(content))
  if (!files['Berry.exe'] || !files['resources/app.asar']) throw new Error('Desktop distribution is incomplete')
  const receipt = safePath(destination, manifestName)
  const previous = !replace && existsSync(receipt) ? manifest(JSON.parse(readFileSync(receipt, 'utf8'))) : {}
  const pendingPath = safePath(destination, pendingName)
  const pending = !replace && existsSync(pendingPath) ? manifest(JSON.parse(readFileSync(pendingPath, 'utf8'))) : {}
  const changed = Object.keys(files).filter(file => files[file] !== previous[file] || Object.hasOwn(pending, file))
  const retired = Object.keys({...previous, ...pending}).filter(file => !Object.hasOwn(files, file))
  if (!changed.length && !retired.length && !existsSync(pendingPath)) return 0
  const checked = new Set<string>()
  for (const file of [...changed, ...retired]) safePath(destination, file, checked)
  for (const file of [manifestName + '.tmp', pendingName + '.tmp', transferName]) safePath(destination, file)
  for (const file of changed) {
    if (hashFile(safePath(source, file)) !== files[file]) throw new Error(`Desktop build hash mismatch: ${file}`)
  }
  if (replace) rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, {recursive: true})
  // This is an interrupted installation receipt, not a backup or machine State.
  // A later candidate must repair every possibly touched file, even when it
  // returns to the last successful release's hashes.
  const affected = Object.fromEntries([...changed, ...retired].map(file => [file, files[file] ?? pending[file] ?? previous[file]!]))
  const pendingTemporary = safePath(destination, pendingName + '.tmp')
  writeFileSync(pendingTemporary, JSON.stringify(affected))
  renameSync(pendingTemporary, pendingPath)
  const transfer = safePath(destination, transferName)
  for (const file of changed) {
    const target = safePath(destination, file)
    mkdirSync(dirname(target), { recursive: true })
    materialize(safePath(source, file), transfer)
    if (hashFile(transfer) !== files[file]) throw new Error(`Desktop copied hash mismatch: ${file}`)
    renameSync(transfer, target)
  }
  for (const file of retired) {
    const path = safePath(destination, file)
    if (existsSync(path)) unlinkSync(path)
  }
  const temporary = safePath(destination, manifestName + '.tmp')
  writeFileSync(temporary, content)
  renameSync(temporary, receipt)
  unlinkSync(pendingPath)
  return changed.length
}

// Validate the staged candidate before executing its record reader. This reads
// the local build, never the installed payload. The caller supplies publisher
// trust; a digest alone is not authentication.
export function inspectDesktop(source: string): string {
  const path = realpathSync(source)
  if (process.platform === 'win32' ? path.startsWith('\\\\') : /^\/mnt\/[a-z](?:\/|$)/i.test(path))
    throw new Error('Desktop integrity inspection must use the native filesystem; use npm run desktop -- --source <distribution> to stage Windows delivery')
  const content = readFileSync(safePath(source, manifestName), 'utf8')
  const files = manifest(JSON.parse(content))
  for (const required of ['Berry.exe', 'resources/app.asar', 'resources/runtime/host/composition/runtime-compatibility.ts'])
    if (!files[required]) throw new Error('Desktop candidate is incomplete: ' + required)
  const checked = new Set<string>(), buffer = Buffer.allocUnsafe(1024 * 1024)
  for (const [file, digest] of Object.entries(files))
    if (hashFile(safePath(source, file, checked), buffer) !== digest) throw new Error('Desktop candidate hash mismatch: ' + file)
  return 'sha256:' + createHash('sha256').update(content).digest('hex')
}

// Borrow only named build inputs. Return the verified bytes themselves so a
// caller cannot accidentally consume a second, unverified read. This receipt
// qualifies these inputs, not the integrity of the whole installed application.
export function readDesktopInputs(source: string, names: readonly string[]) {
  if (lstatSync(source).isSymbolicLink()) throw new Error('Desktop path cannot be a symbolic link')
  const content = readFileSync(safePath(source, manifestName)), files = manifest(JSON.parse(content.toString('utf8')))
  const checked = new Set<string>(), inputs: Record<string, Buffer> = Object.create(null)
  for (const name of names) {
    if (!Object.hasOwn(files, name)) throw new Error('Desktop input is absent from manifest: ' + name)
    const bytes = readFileSync(safePath(source, name, checked))
    if (createHash('sha256').update(bytes).digest('hex') !== files[name]) throw new Error('Desktop input hash mismatch: ' + name)
    inputs[name] = bytes
  }
  return {identity: 'sha256:' + createHash('sha256').update(content).digest('hex'), inputs}
}
