import assert from 'node:assert/strict'
import {test} from 'node:test'
import {workerOperation} from './worker.ts'

test('an operation accepts a posted worker result after the coordinator stalls', async t => {
  const posted = new Int32Array(new SharedArrayBuffer(4))
  const module = new URL('data:text/javascript,' + encodeURIComponent(
    "import {parentPort, workerData} from 'node:worker_threads'\n" +
    "parentPort.postMessage({result: {value: 17}})\nAtomics.store(workerData, 0, 1)\nAtomics.notify(workerData, 0)"))
  const reply = await new Promise<{value: number}>((resolve, reject) => setImmediate(() => {
    workerOperation<{value: number}>(module, posted, {milliseconds: 50, memoryMiB: 32}, t.signal).then(resolve, reject)
    Atomics.wait(posted, 0, 0, 5000)
    Atomics.wait(posted, 0, 1, 100)
  }))
  assert.equal(Atomics.load(posted, 0), 1)
  assert.equal(reply.value, 17)
})
