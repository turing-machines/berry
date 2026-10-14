import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Worker} from 'node:worker_threads'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {JavaScriptPool} from '../adapters/code/pool.ts'
import {JavaScript, queueTimeout} from '../adapters/code/javascript.ts'
import {HostComponents} from '../composition/components.ts'

const input = {state: null, input: 'original', calls: [], results: [], messages: [], budget: {calls: 20, steps: 20, time_ms: 9000}}
const echo = 'let calls = 0; export default input => ({input, calls: ++calls, host: typeof process})'

test('shared evaluators retain fresh guest heaps, captured grants and exact results across machine uses', async t => {
  const pool = new JavaScriptPool(2, 32), first = pool.open(), second = pool.open(), standalone = new JavaScript()
  t.after(async () => {await pool.close(); await standalone.close()})
  assert.equal(first.version, standalone.version, 'Physical placement does not retarget accepted guest implementations')
  const a = first.compile(echo), b = second.compile(echo)
  const results = await Promise.all(Array.from({length: 20}, (_, index) => (index % 2 ? a : b)({...input, input: index})))
  assert.deepEqual(results.map(result => result.result?.content), Array.from({length: 20}, (_, input) => ({input, calls: 1, host: 'undefined'})))
  const granted = first.compile("export default async (_, tools) => tools['private.tool']('first')", {tools: ['private.tool']})
  const denied = second.compile("export default async (_, tools) => tools['private.tool']('second')")
  assert.equal((await granted(input)).calls[0]!.target, 'private.tool')
  await assert.rejects(denied(input), /not a function|unavailable|declared|permitted/)
  assert.deepEqual((await b(input)).result?.content, {input: 'original', calls: 1, host: 'undefined'})
})

test('a machine burst cannot monopolize a shared queue and overload does not discard admitted work', async t => {
  const pool = new JavaScriptPool(1, 24), first = pool.open(), second = pool.open()
  t.after(() => pool.close())
  const finished: string[] = [], a = first.compile('export default input => input'), b = second.compile('export default input => input')
  const hot = Array.from({length: 20}, (_, index) => a({...input, input: index}).then(() => {finished.push('hot')}))
  const quiet = b(input).then(() => {finished.push('quiet')})
  await Promise.all([...hot, quiet])
  assert.ok(finished.indexOf('quiet') <= 2, `Another machine waited behind the entire burst: ${JSON.stringify(finished)}`)

  const full = new JavaScriptPool(1, 1), use = full.open(), step = use.compile('export default input => input')
  t.after(() => full.close())
  const active = step({...input, input: 'active'}), queued = step({...input, input: 'queued'})
  await assert.rejects(step(input), /queue is full/)
  assert.deepEqual((await Promise.all([active, queued])).map(result => result.result?.content), ['active', 'queued'])
  assert.equal((await step(input)).result?.content, input.input)
})

test('closing one machine joins its original compute and leaves a peer usable on the same physical evaluator', async t => {
  const pool = new JavaScriptPool(1, 32), first = pool.open(), second = pool.open()
  t.after(() => pool.close())
  const workers: Worker[] = [], observed = (worker: Worker) => workers.push(worker)
  process.on('worker', observed)
  t.after(() => {process.off('worker', observed)})
  const closedStep = first.compile(echo), peer = second.compile(echo)
  await closedStep(input)
  assert.equal(workers.length, 1)
  const entered = Promise.withResolvers<void>()
  workers[0]!.once('message', message => {assert.equal(message.started, true); entered.resolve()})
  const pending = first.compile('export default () => {while (true) {}}')(input)
  const failed = assert.rejects(pending, /closed|interrupted/)
  await entered.promise
  const closing = first.close()
  const survivor = peer({...input, input: 'peer'})
  await closing; await failed
  assert.deepEqual((await survivor).result?.content, {input: 'peer', calls: 1, host: 'undefined'})
  assert.equal(workers.length, 1, 'Closing a lease cannot retire the shared evaluator')
  await assert.rejects(closedStep(input), /closed/)
  assert.throws(() => first.compile(echo), /closed/)
  assert.deepEqual((await peer(input)).result?.content, {input: 'original', calls: 1, host: 'undefined'})
  await pool.close()
  await assert.rejects(peer(input), /closed/)
  assert.throws(() => pool.open(), /closed/)
})

test('one evaluator loss rejects its original work without poisoning or replaying another machine', async t => {
  const pool = new JavaScriptPool(1, 32), first = pool.open(), second = pool.open()
  t.after(() => pool.close())
  const workers: Worker[] = [], observed = (worker: Worker) => workers.push(worker)
  process.on('worker', observed)
  t.after(() => {process.off('worker', observed)})
  const a = first.compile(echo), b = second.compile(echo)
  await a(input)
  const physical = workers[0]!, post = physical.postMessage.bind(physical)
  t.mock.method(physical, 'postMessage', (message: unknown) => {
    if (message === null) post(message)
    else void physical.terminate()
  })
  const lost = assert.rejects(a(input), /worker.*(exited|failed|unavailable)/)
  const survivor = b({...input, input: 'second'})
  await lost
  assert.deepEqual((await survivor).result?.content, {input: 'second', calls: 1, host: 'undefined'})
  assert.equal(workers.length, 2)
})

test('waiting in the shared pool cannot renew the original transport deadline', async t => {
  const pool = new JavaScriptPool(1, 32), first = pool.open(), second = pool.open()
  t.after(() => pool.close())
  let physical: Worker | undefined
  const observed = (worker: Worker) => {physical = worker}
  process.on('worker', observed)
  t.after(() => {process.off('worker', observed)})
  const a = first.compile(echo), b = second.compile(echo)
  await a(input)
  assert.ok(physical)
  const held = Promise.withResolvers<unknown>(), post = physical.postMessage.bind(physical)
  const intercept = t.mock.method(physical, 'postMessage', (message: unknown) => {held.resolve(message)})
  const active = a(input)
  const envelope = await held.promise
  const expired = assert.rejects(b(input), /compute admission deadline exceeded/)
  const now = performance.now.bind(performance)
  t.mock.method(performance, 'now', () => now() + queueTimeout + 1)
  intercept.mock.restore()
  post(envelope)
  await active; await expired
})

test('a failed transport retains its physical slot until the original worker termination is confirmed', async t => {
  const pool = new JavaScriptPool(1, 32), first = pool.open(), second = pool.open()
  const gate = Promise.withResolvers<void>(), workers: Worker[] = []
  const observed = (worker: Worker) => workers.push(worker)
  process.on('worker', observed)
  t.after(async () => {gate.resolve(); await pool.close(); process.off('worker', observed)})
  const a = first.compile(echo), b = second.compile(echo)
  await a(input)
  const original = workers[0]!, terminate = original.terminate.bind(original)
  t.mock.method(original, 'terminate', () => gate.promise.then(terminate))
  t.mock.method(original, 'postMessage', () => {throw new Error('Transport lost')})
  await assert.rejects(a(input), /unavailable/)
  let finished = false
  const peer = b(input).then(value => {finished = true; return value})
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  assert.equal(workers.length, 1, 'An unconfirmed old worker still occupies physical capacity')
  gate.resolve()
  assert.deepEqual((await peer).result?.content, {input: 'original', calls: 1, host: 'undefined'})
  assert.equal(workers.length, 2)
})

test('ordinary HostComponents close their borrowed use without closing another machine or the process owner', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-code-pool-')), pool = new JavaScriptPool(1, 32)
  const open = async (name: string) => {
    const root = join(directory, name), workspace = join(root, 'workspace')
    await mkdir(workspace, {recursive: true})
    return new HostComponents({workspace, state: join(root, 'machine.sqlite'), environment: {}, codePool: pool}).open()
  }
  const first = await open('first'), second = await open('second')
  t.after(async () => {await first.close(); await second.close(); await pool.close(); await rm(directory, {recursive: true, force: true})})
  assert.notEqual(first.code, second.code)
  assert.deepEqual((await first.code.compile(echo)(input)).result?.content, {input: 'original', calls: 1, host: 'undefined'})
  await first.close()
  assert.deepEqual((await second.code.compile(echo)(input)).result?.content, {input: 'original', calls: 1, host: 'undefined'})
})
