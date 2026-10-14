import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {Component, type ComponentContext} from '../machine/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {ComponentHost} from '../components/host.ts'
import type {ComponentRecord} from '../machine/components.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {buildAssembly,openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Logger} from '../utils/log.ts'
import {Reset, retainMachineSetup} from '../composition/reset.ts'
import {seedResetConversation} from '../evals/fixtures/reset-workload.ts'

const token = 'readiness-test-original-owner-token'
const noInference: typeof fetch = async () => {throw Error('Loading must not dispatch inference')}

async function fixture(t: TestContext, resettable = false) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-assembly-readiness-'))
  let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const entered = Promise.withResolvers<void>(), cancelled = Promise.withResolvers<void>()
  class Slow extends Component<ComponentContribution> {
    static readonly package = {id: 'test/slow', revision: '1', dependencies: [], capabilities: []}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start(_context: ComponentContext, signal: AbortSignal) {
      if (!gate) return {bindings: []}
      entered.resolve()
      const aborted = Promise.withResolvers<never>()
      const abort = () => {cancelled.resolve(); aborted.reject(signal.reason)}
      signal.throwIfAborted(); signal.addEventListener('abort', abort, {once: true})
      try {await Promise.race([gate.promise, aborted.promise]); return {bindings: []}}
      finally {signal.removeEventListener('abort', abort)}
    }
  }
  const declaration = join(directory, 'machine.yaml')
  await writeFile(declaration, stringify({packages: {'test/slow': {version: '1'}}, capabilities: [], entry: null,
    permissions: [], limits: {calls: 4, steps: 256, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const components = () => new HostComponents(undefined, undefined, undefined, [], [], [Slow])
  const originalStore = new MemoryStore(), originalOwner = await components().open()
  const original = await openAssembly(originalStore, bytes, originalOwner, {}, noInference, originalOwner.code)
  const execution = await seedResetConversation(original.machine)
  const source = (await original.machine.state!.get('machine.configuration', 'source')).value
  const records = await Array.fromAsync(originalStore.read())
  await original.machine.close(); await originalOwner.close()
  const owner = await components().open(), restored = Promise.withResolvers<{url: string}>()
  gate = Promise.withResolvers<void>()
  let host: Host | undefined
  const reset = new Reset(directory, retainMachineSetup)
  let settled = false
  const opening = openAssembly(new MemoryStore(records), bytes, owner, {}, noInference, owner.code, undefined, undefined,
    undefined, Logger.silent(), async (machine, configuration) => {
      host = new Host(machine, {...configuration, token}, new SystemClock(), () => owner.channels(machine),
        resettable ? () => reset.request(machine.id, machine.generation) : undefined,
        resettable ? () => reset.capture(machine) : undefined,
        Logger.silent(), () => owner.release(machine), opening.then(() => {}))
      restored.resolve({url: await host.listen()})
    })
  void opening.then(() => {settled = true}, error => {settled = true; restored.reject(error)})
  t.after(async () => {
    gate?.resolve(); await opening.catch(() => {}); await host?.close(); await owner.close()
    await rm(directory, {recursive: true, force: true})
  })
  const {url} = await restored.promise
  const request = async (path: string, init?: RequestInit, status = 200) => {
    const response = await fetch(url + path, {...init, headers: {...init?.headers, authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(2000)})
    assert.equal(response.status, status, path + ': ' + await response.clone().text())
    return response.json()
  }
  return {bytes, execution, opening, entered: entered.promise, cancelled: cancelled.promise,
    request, url, source, capture: async () => JSON.parse(await readFile(join(directory, 'reset-pending.json'), 'utf8')),
    closed: () => host!.closed, settled: () => settled, release: () => gate!.resolve(), close: () => host!.close()}
}

test('restored chat and account/UI observations remain readable while a selected component is blocked', {timeout: 20000}, async t => {
  const f = await fixture(t)
  await f.entered
  assert.equal(f.settled(), false)
  const info = await f.request('/machine')
  assert.equal(info.initializing, true)
  for (const channel of ['account', 'ui', 'configuration', 'components', 'secrets']) assert.ok(info.resources.includes(channel))
  const history = await f.request('/executions/' + encodeURIComponent(f.execution) + '/history?after=0&limit=128')
  assert.equal(history.total, 100)
  assert.equal(history.records.filter((item: {direction: string}) => item.direction === 'input').length, 50)
  assert.equal(history.records.filter((item: {direction: string}) => item.direction === 'output').length, 50)
  assert.equal(history.records[0].content, 'Original user message 0')
  const components = await f.request('/resources/components')
  assert.equal(components.activation.bindings.find((item: {id: string}) => item.id === 'slow').status, 'pending')
  assert.equal(f.settled(), false, 'Observations must not release, activate or bypass the blocked supplier')
  f.release(); await f.opening
  assert.equal((await f.request('/machine')).initializing, undefined)
  assert.deepEqual((await f.request('/executions/' + encodeURIComponent(f.execution) + '/history?after=0&limit=128')).records, history.records)
})

test('closing a readable host cancels pending component acquisition before joining it', {timeout: 20000}, async t => {
  const f = await fixture(t)
  await f.entered
  const closing = f.close()
  await f.cancelled
  await closing
  await assert.rejects(f.opening, /closing|unavailable|aborted/i)
})

test('Reset during initialization cancels its supplier and captures setup before its sole History owner closes', {timeout: 20000}, async t => {
  const f = await fixture(t, true)
  await f.entered
  const before = await f.request('/machine')
  assert.equal(before.initializing, true)
  assert.deepEqual(await f.request('/reset', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({generation: before.generation})}, 202), {resetting: true})
  await f.cancelled
  await f.closed()
  await assert.rejects(f.opening, /closing|unavailable|aborted/i)
  const captured = await f.capture()
  assert.equal(captured.machineId, before.machineId)
  assert.equal(captured.generation, before.generation)
  assert.deepEqual(captured.retained.entries.find((entry: {namespace: string; key: string}) =>
    entry.namespace === 'machine.configuration' && entry.key === 'source').value, f.source)
})
