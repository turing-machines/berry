import {join, resolve, sep} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {lstatSync, existsSync} from 'node:fs'
import {deployDesktop, inspectDesktop} from './desktop-deploy.ts'
import {verifyUICatalogs} from './ui-catalogs.ts'

if (process.argv[1] === fileURLToPath(import.meta.url))
  throw new Error('Use npm run desktop -- --source <verified-distribution>')

// One native owner verifies before stopping Berry, then holds the staged
// reader's SQLite transaction until replacement publishes its receipt.
export async function updateDesktop(source: string, destination: string, state: string, stop: () => void, expectedHead?: string) {
  source = resolve(source); destination = resolve(destination); state = resolve(state)
  if (source === destination || source.startsWith(destination + sep) || destination.startsWith(source + sep))
    throw new Error('Desktop paths must be separate')
  if (state === destination || state.startsWith(destination + sep) || state === source || state.startsWith(source + sep))
    throw new Error('Machine data must be outside the desktop distribution')
  const started = performance.now(), candidate = inspectDesktop(source)
  const installedCatalog = join(destination, 'resources/runtime/host/adapters/json-render/dist')
  if (existsSync(join(installedCatalog, 'catalog.json')))
    verifyUICatalogs(installedCatalog, join(source, 'resources/runtime/host/adapters/json-render/dist'))
  const verifiedMs = performance.now() - started
  stop()
  const replacing = performance.now()
  let present = true
  try {lstatSync(state)}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; present = false}
  const {RuntimeCompatibility} = await import(pathToFileURL(join(source, 'resources/runtime/host/composition/runtime-compatibility.ts')).href)
  const reader = present ? await RuntimeCompatibility.open(state) : undefined
  try {
    if (!reader && expectedHead !== undefined) throw new Error('The prepared machine history is missing')
    const compatibility = reader ? reader.inspect(candidate, expectedHead) : null
    const changed = deployDesktop(source, destination, false, candidate)
    return {candidate, changed, compatibility, verifiedMs, installMs: performance.now() - replacing}
  } finally {await reader?.close()}
}
