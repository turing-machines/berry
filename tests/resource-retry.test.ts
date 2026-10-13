import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, open, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout} from 'node:timers/promises'
import type {Binding, StepInput} from '../machine/control/step.ts'
import type {Tool, ToolResult} from '../machine/control/tool.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {retryDelay} from '../machine/control/retry.ts'
import {setup, limits, TestClock} from './helpers.ts'
import {readObservation} from '../server/protocol.ts'
import {activityWait} from '../clients/app/src/activity.ts'

const main: Binding = {id: 'main', version: 'one', definition: {name: 'main', description: 'Invoke the granted resource'},
  step: ({state, results}) => state === null ? {state: 'pending', consume: [], calls: [{target: 'resource', args: {value: 'original'}}]}
    : {state, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}}
const resource = (execute: Tool['execute'], recover?: Tool['recover']): Binding => ({id: 'resource', version: 'one',
  tool: {definition: {name: 'resource', description: 'Controlled local resource'}, execute, ...(recover ? {recover} : {})}})
const busy: ToolResult = {isError: true, content: {code: 'BUSY'}, retry: {kind: 'transient', after_ms: 0}}
const ready: ToolResult = {isError: false, content: 'ready'}
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {if (check()) return; await setTimeout(5)}
  throw new Error('Resource witness did not reach its boundary')
}

test('a busy local file retries under Control and records one effect with every original failed attempt', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-local-retry-')), lock = join(directory, 'lease'), output = join(directory, 'output')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(lock, 'another owner')
  const contexts: Parameters<Tool['execute']>[1][] = []
  const f = await setup([main, resource(async (args, call) => {
    contexts.push(call)
    assert.deepEqual(args, {value: 'original'})
    let lease
    try {lease = await open(lock, 'wx')}
    catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, 'EEXIST')
      await rm(lock)
      return busy
    }
    try {await writeFile(output, 'exactly one effect', {flag: 'wx'}); return ready}
    finally {await lease.close(); await rm(lock)}
  })])
  t.after(() => f.control.close())
  const id = await f.control.start('main', undefined, ['resource'], limits)
  assert.deepEqual(await f.control.run(id), {status: 'completed', content: 'ready'})
  assert.equal(await readFile(output, 'utf8'), 'exactly one effect')
  assert.equal(contexts.length, 2)
  assert.equal(contexts[0]!.id, contexts[1]!.id, 'Logical authority stays on the original call')
  assert.notEqual(contexts[0]!.id, contexts[1]!.attempt!.id, 'A new operation has its own accounting identity')
  const call = f.control.view(id).calls[0]!
  assert.equal(call.attempts!.length, 1)
  assert.deepEqual(await f.control.outcome(call.attempts![0]!.outcome), {status: 'failed', content: {code: 'BUSY'}})
  const restored = await setup([main, resource(async () => {throw new Error('Completed work must not reopen')})], new MemoryStore(await Array.fromAsync(f.store.read())))
  t.after(() => restored.control.close())
  assert.deepEqual(restored.control.view(id).calls, f.control.view(id).calls)
})

test('permanent local denial, resource loss, uncertain effects and malformed retry metadata stay contained', async t => {
  for (const mode of ['denied', 'lost', 'unknown', 'invalid', 'nested'] as const) await t.test(mode, async t => {
    let attempts = 0
    const f = await setup([main, resource(async () => {
      attempts++
      if (mode === 'unknown') throw new Error('Local process exited after an unconfirmed write')
      if (mode === 'invalid') return {...busy, retry: {kind: 'transient', after_ms: -1}}
      return {isError: true, content: {code: mode, ...(mode === 'nested' ? {retry: {kind: 'transient'}} : {})}}
    }), {id: 'other', version: 'one', definition: {name: 'other', description: 'Unrelated work'},
      step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: 'unaffected'}})}])
    t.after(() => f.control.close())
    const id = await f.control.start('main', undefined, ['resource'], limits)
    assert.equal((await f.control.run(id)).status, mode === 'unknown' || mode === 'invalid' ? 'unknown' : 'failed')
    const other = await f.control.start('other', undefined, [], limits)
    assert.equal((await f.control.run(other)).status, 'completed')
    assert.equal(f.control.available, true); assert.equal(attempts, 1)
  })
})

test('local job reconciliation reads the original operation without submitting the effect again', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-local-reconcile-')), path = join(directory, 'job')
  t.after(() => rm(directory, {recursive: true, force: true}))
  let submissions = 0, observations = 0
  const operations: string[] = []
  const retry: ToolResult = {...busy, retry: {...busy.retry!, mode: 'recover'}}
  const f = await setup([main, resource(async (_args, call) => {
    submissions++; operations.push(call.attempt?.id ?? call.id)
    await writeFile(path, 'original result', {flag: 'wx'})
    return retry
  }, async (_args, call) => {
    observations++; operations.push(call.attempt?.id ?? call.id)
    return observations === 1 ? retry : {isError: false, content: await readFile(path, 'utf8')}
  })])
  t.after(() => f.control.close())
  const id = await f.control.start('main', undefined, ['resource'], limits)
  assert.deepEqual(await f.control.run(id), {status: 'completed', content: 'original result'})
  assert.equal(submissions, 1); assert.equal(observations, 2)
  assert.equal(new Set(operations).size, 1)
  assert.equal(f.control.view(id).calls[0]!.attempts!.length, 2)
})

test('shared call allowance and retry limits both bound a persistently busy local resource', async t => {
  for (const calls of [1, 2, 20]) {
    let attempts = 0
    const f = await setup([main, resource(async () => {attempts++; return busy})])
    t.after(() => f.control.close())
    const id = await f.control.start('main', undefined, ['resource'], {...limits, calls})
    assert.equal((await f.control.run(id)).status, 'failed')
    assert.equal(attempts, Math.min(calls, 4))
  }
})

test('a retained local retry wait survives restart, permits unrelated work and respects cancellation', async t => {
  let attempts = 0
  const bindings = [main, resource(async () => {attempts++; return {...busy, retry: {kind: 'transient' as const, after_ms: 2000}}}),
    {id: 'other-resource', version: 'one', tool: {definition: {name: 'other-resource', description: 'Unrelated local operation'}, execute: async () => ready}},
    {id: 'other', version: 'one', definition: {name: 'other', description: 'Independent work'},
      step: (input: StepInput) => input.state === null
        ? {state: 'pending', consume: [], calls: [{target: 'other-resource'}]}
        : {state: input.state, consume: input.results.map(result => result.id), calls: [], result: input.results[0]!.outcome}}]
  const f = await setup(bindings, undefined, undefined, 1)
  t.after(() => f.control.close())
  const id = await f.control.start('main', undefined, ['resource'], limits)
  const running = f.control.run(id)
  await until(() => !!f.control.view(id).calls[0]?.retry)
  const observed = readObservation(await f.control.queries.observe(id, {signal: t.signal}))
  assert.equal(observed.calls[0]!.attempts!.length, 1)
  assert.equal(activityWait(observed.calls[0]!, f.clock.now()), 'Retry 1 · waiting 2s before resource request')
  const saved = await Array.fromAsync(f.store.read())
  const other = await f.control.start('other', undefined, ['other-resource'], limits)
  assert.equal((await f.control.run(other)).status, 'completed')
  await f.control.cancel(id); await running; await f.control.close()
  const clock = new TestClock(); clock.time = 2000
  const restored = await setup(bindings, new MemoryStore(saved), clock)
  t.after(() => restored.control.close())
  const again = restored.control.run(id)
  await setTimeout(30)
  assert.equal(restored.control.view(id).calls[0]!.retry!.at, 3000)
  assert.equal(attempts, 1)
  await restored.control.cancel(id)
  assert.equal((await again).status, 'cancelled'); assert.equal(attempts, 1)
})

test('retry admission refuses a wait beyond the original deadline and changing failure kind cannot renew the allowance', async t => {
  let attempts = 0
  const f = await setup([main, resource(async () => {attempts++; return {...busy, retry: {kind: 'transient', after_ms: 10000}}})])
  t.after(() => f.control.close())
  const id = await f.control.start('main', undefined, ['resource'], limits)
  assert.equal((await f.control.run(id)).status, 'failed'); assert.equal(attempts, 1)
  assert.equal(retryDelay('same', {kind: 'transient'}, 4), undefined)
  assert.equal(retryDelay('same', {kind: 'rate_limit'}, 6), undefined)
  assert.equal(retryDelay('same', {kind: 'connection'}, 4), undefined)
})
