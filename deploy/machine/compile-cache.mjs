// Build-time preparation of immutable runtime modules, never customer work.
import assert from 'node:assert/strict'
import {Worker} from 'node:worker_threads'
import {getCompileCacheDir, flushCompileCache} from 'node:module'

assert.ok(getCompileCacheDir(), 'The hosted image build must enable its module cache')
assert.equal(process.getuid(), 1000, 'Prepare the cache under the runtime UID')
await import('../../composition/assembly.ts')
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
