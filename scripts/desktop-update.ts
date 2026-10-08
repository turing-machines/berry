import {join, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {lstatSync} from 'node:fs'
import {deployDesktop, inspectDesktop} from './desktop-deploy.ts'

// Invoke with the staged distribution's native Node after stopping its old
// desktop. The actual candidate reader holds SQLite's read transaction through
// installation, excluding a new machine writer until the receipt is published.
const [sourceArgument, destinationArgument, stateArgument, expectedHead, ...extra] = process.argv.slice(2)
if (!sourceArgument || !destinationArgument || !stateArgument || extra.length)
  throw new Error('Usage: desktop-update.ts <staged-distribution> <installation> <inactive-machine.sqlite> [expected-history-head]')
const source = resolve(sourceArgument), destination = resolve(destinationArgument), state = resolve(stateArgument)
if (state === destination || state.startsWith(destination + sep) || state === source || state.startsWith(source + sep))
  throw new Error('Machine data must be outside the desktop distribution')
const candidate = inspectDesktop(source)
let present = true
try {lstatSync(state)}
catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; present = false}
const {RuntimeCompatibility} = await import(pathToFileURL(join(source, 'resources/runtime/host/composition/runtime-compatibility.ts')).href)
const reader = present ? await RuntimeCompatibility.open(state) : undefined
try {
  if (!reader && expectedHead !== undefined) throw new Error('The prepared machine history is missing')
  const compatibility = reader ? reader.inspect(candidate, expectedHead) : null
  const changed = deployDesktop(source, destination, false, candidate)
  process.stdout.write(JSON.stringify({candidate, changed, compatibility}) + '\n')
} finally {await reader?.close()}
