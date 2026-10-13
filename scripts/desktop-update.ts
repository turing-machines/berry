import {join, resolve, sep} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {lstatSync, existsSync, readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {deployDesktop, inspectDesktop} from './desktop-deploy.ts'
import {verifyUICatalogs} from './ui-catalogs.ts'

if (process.argv[1] === fileURLToPath(import.meta.url))
  throw new Error('Use npm run desktop -- --source <verified-distribution>')

// One native owner verifies before stopping Berry, then holds the staged
// reader's SQLite transaction until replacement publishes its receipt.
export async function updateDesktop(source: string, destination: string, state: string, stop: () => void, expectedHead?: string, expectedInstalled?: string) {
  source = resolve(source); destination = resolve(destination); state = resolve(state)
  if (source === destination || source.startsWith(destination + sep) || destination.startsWith(source + sep))
    throw new Error('Desktop paths must be separate')
  if (state === destination || state.startsWith(destination + sep) || state === source || state.startsWith(source + sep))
    throw new Error('Machine data must be outside the desktop distribution')
  if (expectedInstalled !== undefined && !/^sha256:[a-f0-9]{64}$/.test(expectedInstalled)) throw new Error('Invalid installed desktop identity')
  const requireInstalled = () => {
    if (expectedInstalled === undefined) return
    const identity = 'sha256:' + createHash('sha256').update(readFileSync(join(destination, '.berry-desktop-files.json'))).digest('hex')
    if (identity !== expectedInstalled) throw new Error('Installed desktop changed; combine and qualify the current release before replacement')
  }
  const started = performance.now(), candidate = inspectDesktop(source)
  const installedCatalog = join(destination, 'resources/runtime/host/adapters/json-render/dist')
  if (existsSync(join(installedCatalog, 'catalog.json')))
    await verifyUICatalogs(installedCatalog, join(source, 'resources/runtime/host/adapters/json-render/dist'),
      pathToFileURL(join(source, 'resources/runtime/host/adapters/json-render/catalog.ts')).href)
  const verifiedMs = performance.now() - started
  requireInstalled()
  stop()
  const replacing = performance.now()
  let present = true
  try {lstatSync(state)}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; present = false}
  const {RuntimeCompatibility} = await import(pathToFileURL(join(source, 'resources/runtime/host/composition/runtime-compatibility.ts')).href)
  const reader = present ? await RuntimeCompatibility.open(state) : undefined
  try {
    // Check again while the existing SQLite writer exclusion is held. Another
    // delivery may have completed between candidate verification and this lock.
    requireInstalled()
    if (!reader && expectedHead !== undefined) throw new Error('The prepared machine history is missing')
    const compatibility = reader ? reader.inspect(candidate, expectedHead) : null
    const changed = deployDesktop(source, destination, false, candidate)
    return {candidate, changed, compatibility, verifiedMs, installMs: performance.now() - replacing}
  } finally {await reader?.close()}
}
