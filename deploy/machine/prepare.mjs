// Build immutable startup content and modules, never customer work.
import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {Worker} from 'node:worker_threads'
import {getCompileCacheDir, flushCompileCache} from 'node:module'

assert.ok(getCompileCacheDir(), 'The hosted image build must enable its module cache')
assert.equal(process.getuid(), 1000, 'Prepare the cache under the runtime UID')
const {buildHostedAssembly, readHostedDeclaration} = await import('../../composition/hosted-assembly.ts')
await import('../../composition/host-pool-server.ts')
// A hosted machine's sandbox starts its Computer worker, and the browser
// library it locates, from these same files on first use.
await import('../../components/computer/resource.ts')
await import('playwright-core')
// The hosted Assistant derives from the desktop Assistant and compiles with the
// same public bundle compiler as desktop packaging. The image owns both generated
// files, the declaration as its inspectable source; machine identity, History and
// custody enter only at run time.
const hosted = new URL('../../assemblies/hosted/', import.meta.url)
await mkdir(hosted)
await writeFile(new URL('machine.yaml', hosted), await readHostedDeclaration(), {flag: 'wx'})
await writeFile(new URL('machine.bundle', hosted), await buildHostedAssembly(), {flag: 'wx'})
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
