import {readFile, writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {directoryAllowance} from '../adapters/workspace/directory.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {modelJson} from '../adapters/models/json-text.ts'

const [manifest, destination, hosting, image] = process.argv.slice(2)
if (!manifest || !destination || !['external', 'process', 'container'].includes(hosting ?? '')
  || process.argv.length !== (hosting === 'container' ? 6 : 5))
  throw new Error('Usage: node scripts/model-server-package.ts <model-capabilities.json> <output.bundle> <external|process|container> [immutable-image for container]')
const value = modelJson(await readFile(manifest, 'utf8'))
const workspace = hosting === 'process' ? new Workspace(resolve('components/model-server')) : undefined
try {
  const deployment = hosting === 'external' ? {kind: 'external'} as const
    : hosting === 'container' ? {kind: 'container', image: image!} as const
    : {kind: 'process', program: await (async () => {
      const memory = new Memory(), {root} = await workspace!.capture('service', async value => memory.put(value), AbortSignal.timeout(30000))
      return exportBundle(memory, root, directoryAllowance.bundle)
    })()} as const
  const bytes = modelServerPackage(deployment, value as {capability: string; model: string; revision: string}[])
  await writeFile(destination, bytes, {flag: 'wx'})
  console.log(JSON.stringify({source: resolve(destination), integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length}))
} finally {await workspace?.close()}
