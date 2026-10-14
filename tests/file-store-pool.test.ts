import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Worker} from 'node:worker_threads'
import {spawnSync} from 'node:child_process'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'

test('storage shutdown acknowledges durable History and exits despite inherited preload timers', {timeout: 30000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-preload-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  for (const isolated of [false, true]) {
    const program = `
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {FileStore} from ${JSON.stringify(new URL('../adapters/stores/file.ts', import.meta.url).href)}
import {FileStorePool} from ${JSON.stringify(new URL('../adapters/stores/pool.ts', import.meta.url).href)}
import {History} from ${JSON.stringify(new URL('../machine/history/history.ts', import.meta.url).href)}
import {address} from ${JSON.stringify(new URL('../machine/memory/value.ts', import.meta.url).href)}
const path = ${JSON.stringify(join(root, isolated ? 'process.sqlite' : 'thread.sqlite'))}
const pool = new FileStorePool(1, undefined, 256, ${isolated})
const original = await History.open(new FileStore(path, {}, pool), () => 'original-preloaded-store')
await original.commit(1, [{type:'original'}], ['retained preload witness'])
await original.close()
await pool.close()
const reopened = await History.open(new FileStore(path), () => assert.fail('History identity was replaced'))
assert.equal(reopened.machineId, 'original-preloaded-store')
assert.equal(reopened.revision, 2)
assert.equal(await reopened.value(address('retained preload witness')), 'retained preload witness')
await reopened.close()
writeFileSync(1, 'Original History reopened after shutdown\\n')
process.exit(0)
`
    const script = join(root, isolated ? 'process.mjs' : 'thread.mjs')
    await writeFile(script, program)
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,setInterval(()%20%3D%3E%20%7B%7D%2C%2060000)',
      script], {encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 65536})
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'Original History reopened after shutdown\n')
  }
})

test('isolated journal retirement returns its address space and a later open keeps the exact History', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-isolated-store-')), pool = new FileStorePool(1, root, 256, true)
  const path = join(root, 'machine.sqlite'), histories: History[] = []
  t.after(async () => {await Promise.allSettled(histories.map(history => history.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  const store = new FileStore(path, {}, pool)
  const history = await History.open(store, () => 'original')
  histories.push(history)
  await history.commit(1, [{type: 'original'}], ['retained', null])
  assert.deepEqual(await store.get([{sequence: 999, ref: address('missing')}]), [undefined])
  const owner = (await pool.statistics())[0]!.worker!.processId
  assert.notEqual(owner, process.pid)
  await pool.retireIdle()
  assert.equal((await pool.statistics())[0]!.worker!.processId, owner, 'A live namespace keeps its original writer')
  await history.close()
  await pool.retireIdle()
  assert.equal((await pool.statistics())[0]!.worker, undefined)
  assert.throws(() => process.kill(owner, 0), {code: 'ESRCH'}, 'Retirement joins the actual process exit')
  const restored = await History.open(new FileStore(path, {}, pool), () => assert.fail('Must retain the machine identity'))
  histories.push(restored)
  assert.equal(restored.machineId, 'original')
  assert.equal(await restored.value(address('retained')), 'retained')
  assert.equal(await restored.value(address(null)), null)
  assert.notEqual((await pool.statistics())[0]!.worker!.processId, owner)
})

test('shared storage keeps four independent writers on one worker and closes only the selected file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-pool-')), pool = new FileStorePool(1)
  const histories: History[] = [], workers = new Set<Worker>(), post = Worker.prototype.postMessage
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (args[0]?.operation === 'open') workers.add(this)
    post.apply(this, args)
  })
  t.after(async () => {await Promise.allSettled(histories.map(history => history.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  assert.deepEqual(await pool.statistics(), [{stores: 0, worker: undefined}], 'Observation must not start a worker')
  histories.push(...await Promise.all(Array.from({length: 4}, (_, i) =>
    History.open(new FileStore(join(root, i + '.sqlite'), {}, pool), () => 'machine-' + i))))
  assert.equal(workers.size, 1)
  const [statistics] = await pool.statistics()
  assert.equal(statistics!.stores, 4)
  assert.ok(statistics!.worker!.heap.used_heap_size > 0)
  assert.ok(statistics!.worker!.cpu.user >= 0)
  await Promise.all(histories.map((history, i) => history.commit(1, [{type: 'original', machine: i}], ['private-' + i])))
  await assert.rejects(History.open(new FileStore(join(root, '0.sqlite'), {}, pool), () => 'must-not-open'), /locked|busy/i)
  for (const [i, history] of histories.entries()) {
    assert.equal(await history.value(address('private-' + i)), 'private-' + i)
    await assert.rejects(history.value(address('private-' + ((i + 1) % 4))), /Unknown/)
  }
  await histories[0]!.close()
  const reopened = await History.open(new FileStore(join(root, '0.sqlite'), {}, pool), () => assert.fail('Must retain original identity'))
  histories.push(reopened)
  assert.equal(reopened.machineId, 'machine-0')
  await histories[1]!.commit(2, [{type: 'neighbor-survived'}])
  assert.equal(histories[1]!.revision, 3)
  assert.equal(workers.size, 1)
  await Promise.all(histories.map(history => history.close()))
  await pool.close()
  assert.ok([...workers].every(worker => worker.threadId === -1))
})

test('shared storage rotates ready files instead of draining one file burst first', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-fair-')), pool = new FileStorePool(1)
  const first = new FileStore(join(root, 'first.sqlite'), {}, pool), second = new FileStore(join(root, 'second.sqlite'), {}, pool)
  t.after(async () => {await first.close(); await second.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  await Promise.all([Array.fromAsync(first.read()), Array.fromAsync(second.read())])
  const order: number[] = [], post = Worker.prototype.postMessage
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    for (const request of args[0]?.operation === 'batch' ? args[0].requests : [args[0]])
      if (request?.operation === 'get') order.push(request.store)
    post.apply(this, args)
  })
  const missing = [{sequence: 0, ref: address('absent')}]
  const burst = Array.from({length: 12}, () => first.get(missing)), neighbor = second.get(missing)
  await neighbor
  assert.ok(order.indexOf(2) >= 0 && order.indexOf(2) <= 2, JSON.stringify(order))
  await Promise.all(burst)
  assert.equal(order.filter(id => id === 1).length, 12)
})

test('cold machine reads share bounded worker messages while failed opens remain local to their namespace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-cold-batch-')), pool = new FileStorePool(1, root)
  const stores: FileStore[] = [], batches: string[][] = [], post = Worker.prototype.postMessage
  t.after(async () => {await Promise.allSettled(stores.map(store => store.close())); await pool.close(); await rm(root, {recursive: true, force: true})})
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (args[0]?.operation === 'batch') batches.push(args[0].requests.map((request: {operation: string}) => request.operation))
    post.apply(this, args)
  })
  for (let index = 0; index < 130; index++) stores.push(new FileStore(join(root, index + '.sqlite'), {}, pool))
  const duplicate = new FileStore(join(root, '0.sqlite'), {}, pool)
  stores.push(duplicate)
  const rejected = assert.rejects(Array.fromAsync(duplicate.read()), /already owned/)
  assert.deepEqual(await Promise.all(stores.slice(0, -1).map(store => Array.fromAsync(store.read()))), Array.from({length: 130}, () => []))
  await rejected
  assert.ok(batches.some(batch => batch.length > 1 && batch[0] === 'open'))
  assert.ok(batches.some(batch => batch.length > 1 && batch[0] === 'read'))
  assert.ok(batches.every(batch => batch.length <= 64 && batch.every(operation => operation === batch[0])))
  assert.deepEqual(await Array.fromAsync(stores[0]!.read()), [], 'A refused duplicate cannot release the original namespace')
})

test('close joins operations accepted before the open acknowledgement and refuses later calls', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-open-close-')), pool = new FileStorePool(1), path = join(root, 'original.sqlite')
  const store = new FileStore(path, {}, pool)
  t.after(async () => {await store.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  const reading = Array.fromAsync(store.read()), closing = store.close()
  await assert.rejects(store.get([{sequence: 0, ref: address('late')}]), /closing/)
  assert.deepEqual(await reading, [])
  await closing
  const replacement = new FileStore(path, {}, pool)
  try {assert.deepEqual(await Array.fromAsync(replacement.read()), [])}
  finally {await replacement.close()}
})

for (const shared of [false, true]) test('a lost shared-worker acknowledgement preserves the committed ' + (shared ? 'namespace' : 'file') + ' and invalidates every affected use', {timeout: 10000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-shared-loss-')), pool = new FileStorePool(1, shared ? root : undefined)
  const aPath = join(root, 'a.sqlite'), bPath = join(root, 'b.sqlite')
  const a = await History.open(new FileStore(aPath, {}, pool), () => 'a')
  const b = await History.open(new FileStore(bPath, {}, pool), () => 'b')
  t.after(async () => {await Promise.allSettled([a.close(), b.close()]); await pool.close(); await rm(root, {recursive: true, force: true})})
  const post = Worker.prototype.postMessage
  let armed = true
  const mock = t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (armed && args[0]?.operation === 'append') {
      armed = false
      this.removeAllListeners('message')
      this.once('message', () => {void this.terminate()})
    }
    post.apply(this, args)
  })
  await assert.rejects(a.commit(1, [{type: 'original-commit'}]), /worker exited/i)
  assert.equal(a.revision, 1, 'No lost acknowledgement may become published state')
  await assert.rejects(b.commit(1, [{type: 'must-not-dispatch'}]), /worker exited/i)
  await Promise.all([a.close(), b.close()])
  mock.mock.restore()
  const restoredA = await History.open(new FileStore(aPath, {}, pool), () => assert.fail())
  const restoredB = await History.open(new FileStore(bPath, {}, pool), () => assert.fail())
  try {
    assert.equal(restoredA.revision, 2)
    assert.deepEqual(restoredA.commits[1]!.events, [{type: 'original-commit'}])
    assert.equal(restoredB.revision, 1)
    await restoredB.commit(1, [{type: 'fresh-explicit-use'}])
  } finally {await restoredA.close(); await restoredB.close()}
})

test('failure in one storage worker leaves another worker and its original machine usable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-lanes-')), pool = new FileStorePool(2)
  const a = await History.open(new FileStore(join(root, 'a.sqlite'), {}, pool), () => 'a')
  const b = await History.open(new FileStore(join(root, 'b.sqlite'), {}, pool), () => 'b')
  t.after(async () => {await Promise.allSettled([a.close(), b.close()]); await pool.close(); await rm(root, {recursive: true, force: true})})
  const post = Worker.prototype.postMessage
  let armed = true
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (armed && args[0]?.operation === 'append') {armed = false; void this.terminate(); return}
    post.apply(this, args)
  })
  await assert.rejects(a.commit(1, [{type: 'not-dispatched'}]), /worker exited/i)
  await b.commit(1, [{type: 'neighbor-progress'}])
  assert.equal(b.revision, 2)
  assert.deepEqual(b.commits[1]!.events, [{type: 'neighbor-progress'}])
})

test('lost opening acknowledgement cannot release the writer before its worker exits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-open-loss-')), pool = new FileStorePool(1)
  t.after(async () => {await pool.close(); await rm(root, {recursive: true, force: true})})
  const post = Worker.prototype.postMessage
  let worker: Worker | undefined, armed = true
  const mock = t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (armed && args[0]?.operation === 'open') {
      armed = false; worker = this
      this.removeAllListeners('message')
      this.once('message', () => {void this.terminate()})
    }
    post.apply(this, args)
  })
  const path = join(root, 'original.sqlite'), store = new FileStore(path, {}, pool)
  await assert.rejects(Array.fromAsync(store.read()), /worker exited/i)
  await store.close()
  assert.equal(worker?.threadId, -1)
  mock.mock.restore()
  const reopened = await History.open(new FileStore(path, {}, pool), () => 'fresh-after-confirmed-release')
  try {assert.equal(reopened.machineId, 'fresh-after-confirmed-release')}
  finally {await reopened.close()}
})

test('telemetry tolerates an actual worker exit between its liveness check and heap observation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-observer-exit-')), pool = new FileStorePool(1)
  const store = new FileStore(join(root, 'original.sqlite'), {}, pool)
  t.after(async () => {await store.close(); await pool.close(); await rm(root, {recursive: true, force: true})})
  await Array.fromAsync(store.read())
  const original = Worker.prototype.getHeapStatistics
  t.mock.method(Worker.prototype, 'getHeapStatistics', async function(this: Worker, ...args: Parameters<Worker['getHeapStatistics']>) {
    await this.terminate()
    return original.apply(this, args)
  })
  const [statistics] = await pool.statistics()
  assert.equal(statistics!.worker, undefined)
})

test('queued storage time does not consume the acknowledgement deadline or invalidate neighboring stores', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-queue-time-')), pool = new FileStorePool(1)
  const a = new FileStore(join(root, 'a.sqlite'), {}, pool), b = new FileStore(join(root, 'b.sqlite'), {}, pool)
  const post = Worker.prototype.postMessage
  const held: {worker: Worker; args: Parameters<Worker['postMessage']>}[] = []
  const posted = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  t.after(async () => {
    t.mock.timers.reset()
    for (const item of held) if (item.worker.threadId >= 0) post.apply(item.worker, item.args)
    await Promise.allSettled([a.close(), b.close()]); await pool.close(); await rm(root, {recursive: true, force: true})
  })
  await Promise.all([Array.fromAsync(a.read()), Array.fromAsync(b.read())])
  let count = 0
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (args[0]?.operation === 'get' && count < 2) {
      held.push({worker: this, args}); posted[count++]!.resolve(); return
    }
    post.apply(this, args)
  })
  t.mock.timers.enable({apis: ['setTimeout']})
  const missing = [{sequence: 0, ref: address('missing')}]
  const first = a.get(missing), second = b.get(missing)
  await posted[0]!.promise
  t.mock.timers.tick(29000)
  const one = held.shift()!; post.apply(one.worker, one.args)
  await posted[1]!.promise
  t.mock.timers.tick(2000)
  const stats = await pool.statistics()
  assert.equal(stats[0]!.worker!.pending, 1)
  const two = held.shift()!; post.apply(two.worker, two.args)
  assert.deepEqual(await Promise.all([first, second]), [[undefined], [undefined]])
  assert.deepEqual(await a.get(missing), [undefined])
  assert.deepEqual(await b.get(missing), [undefined])
})

test('a dispatched storage operation still expires and preserves uncertainty for all borrowed stores', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-store-dispatch-time-')), pool = new FileStorePool(1)
  const a = new FileStore(join(root, 'a.sqlite'), {}, pool), b = new FileStore(join(root, 'b.sqlite'), {}, pool)
  t.after(async () => {
    t.mock.timers.reset(); await Promise.allSettled([a.close(), b.close()]); await pool.close(); await rm(root, {recursive: true, force: true})
  })
  await Promise.all([Array.fromAsync(a.read()), Array.fromAsync(b.read())])
  const post = Worker.prototype.postMessage, entered = Promise.withResolvers<void>()
  t.mock.method(Worker.prototype, 'postMessage', function(this: Worker, ...args: Parameters<Worker['postMessage']>) {
    if (args[0]?.operation === 'get') {entered.resolve(); return}
    post.apply(this, args)
  })
  t.mock.timers.enable({apis: ['setTimeout']})
  const missing = [{sequence: 0, ref: address('missing')}]
  const first = assert.rejects(a.get(missing), /acknowledgement deadline/)
  const second = assert.rejects(b.get(missing), /acknowledgement deadline/)
  await entered.promise
  t.mock.timers.tick(30000)
  await Promise.all([first, second])
})
