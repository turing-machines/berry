import {readFile, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {modelJson} from '../adapters/models/json-text.ts'

const [manifest, destination, image] = process.argv.slice(2)
if (!manifest || !destination || process.argv.length > 5) throw new Error('Usage: node scripts/model-server-package.ts <model-capabilities.json> <output.bundle> [immutable-image]')
const value = modelJson(await readFile(manifest, 'utf8'))
if (!Array.isArray(value) || value.some(item => item === null || typeof item !== 'object' || Array.isArray(item)
  || Object.keys(item).sort().join(',') !== 'capability,model,revision' || Object.values(item).some(value => typeof value !== 'string')))
  throw new Error('Capability manifest is an array of {capability, model, revision}; obtain exact revisions from the server catalog')
const workspace = new Workspace(resolve('components/model-server'))
try {
  const bytes = modelServerPackage(image ? {image} : await workspace.capture('service', AbortSignal.timeout(30000)), value as {capability: string; model: string; revision: string}[])
  await writeFile(destination, bytes, {flag: 'wx'})
  console.log(JSON.stringify({source: resolve(destination), integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length}))
} finally {await workspace.close()}
