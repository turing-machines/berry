// Build immutable startup content and modules, never customer work.
import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {Worker} from 'node:worker_threads'
import {getCompileCacheDir, flushCompileCache} from 'node:module'

assert.ok(getCompileCacheDir(), 'The hosted image build must enable its module cache')
assert.equal(process.getuid(), 1000, 'Prepare the cache under the runtime UID')
const {buildAssembly} = await import('../../composition/assembly.ts')
await import('../../composition/host-pool-server.ts')
// A hosted machine's sandbox starts its Computer worker, and the browser
// library it locates, from these same files on first use.
await import('../../components/computer/resource.ts')
await import('playwright-core')
// Use the same public bundle compiler as desktop packaging. The image owns
// this generated file; machine identity, History and custody enter only at run time.
await writeFile(new URL('../../assemblies/hosted/machine.bundle', import.meta.url),
  await buildAssembly(fileURLToPath(new URL('../../assemblies/hosted/machine.yaml', import.meta.url))), {flag: 'wx'})
flushCompileCache()

// Loading this exact worker caches its complete TypeScript graph. A null
// message closes its transport after initialization without any guest proposal.
const worker = new Worker(new URL('../../adapters/code/worker.ts', import.meta.url))
const exited = new Promise((resolve, reject) => {
  worker.once('error', reject)
  worker.once('exit', code => code === 0 ? resolve() : reject(new Error('Code worker preparation failed')))
})
worker.postMessage(null)
await exited
flushCompileCache()
