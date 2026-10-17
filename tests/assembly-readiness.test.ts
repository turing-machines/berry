import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parse, stringify} from 'yaml'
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
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {Agents, agentId} from '../machine/agents.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {TestComponent} from './fixtures/component.ts'
import {bundleRoot} from '../machine/memory/bundle.ts'
import {MachinePermissions} from '../machine/permissions.ts'

const token = 'readiness-test-original-owner-token'
const noInference: typeof fetch = async () => {throw Error('Loading must not dispatch inference')}

async function fixture(t: TestContext, {resettable = false, working = false, entry, loading = false, hosting = false, blockingDriver = false, retainedOnly = false}:
  Readonly<{resettable?: boolean; working?: boolean; entry?: Binding; loading?: boolean; hosting?: boolean; blockingDriver?: boolean; retainedOnly?: boolean}> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-assembly-readiness-'))
  let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined
  const entered = Promise.withResolvers<void>(), cancelled = Promise.withResolvers<void>()
  const driver = (name: string): ComponentContribution => ({drivers: [{name, version: '1',
    validate: async () => {}, start: async () => {throw Error('Observation must not start a service')}}]})
  class Driver extends Component<ComponentContribution> {
    static readonly package = {id: 'test/driver', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = {drivers: ['ready']}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start() {return driver('ready')}
  }
  class Slow extends Component<ComponentContribution> {
    static readonly package = {id: 'test/slow', revision: '1', dependencies: [], capabilities: []}
    static readonly contributes = blockingDriver ? {drivers: ['slow']} : {}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    async start(_context: ComponentContext, signal: AbortSignal) {
      if (!gate || loading) return blockingDriver ? driver('slow') : {bindings: []}
      entered.resolve()
      const aborted = Promise.withResolvers<never>()
      const abort = () => {cancelled.resolve(); aborted.reject(signal.reason)}
      signal.throwIfAborted(); signal.addEventListener('abort', abort, {once: true})
      try {await Promise.race([gate.promise, aborted.promise]); return blockingDriver ? driver('slow') : {bindings: []}}
      finally {signal.removeEventListener('abort', abort)}
    }
  }
  const declaration = join(directory, 'machine.yaml')
  const permissions = working ? ['openrouter-haiku'] : [], requests: unknown[] = []
  const send: typeof fetch = working ? async (_url, init) => {
    requests.push(JSON.parse(init!.body as string))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Independent ready answer'}}],
      usage: {prompt_tokens: 10, completion_tokens: 4, total_tokens: 14}})
  } : noInference
  const keys = working ? {openrouter: 'controlled-readiness-key'} : {}
  await writeFile(declaration, stringify({packages: {'test/slow': {version: '1'}, ...(working ? {'berry/openrouter': {version: '2'}} : {}),
    ...(hosting ? {'test/driver': {version: '1'}} : {}),
    ...(entry ? {'host-entry': {version: '1'}} : {})},
    capabilities: [...entry ? [entry.id] : [], ...hosting ? ['machine.service.inspect', 'machine.schedule.inspect'] : []],
    entry: entry?.id ?? null, permissions, limits: {calls: 4, steps: 256, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  // A newer app declares another permission and other limits for a retained machine.
  const newer = join(directory, 'newer.yaml')
  await writeFile(newer, stringify({...parse(await readFile(declaration, 'utf8')), permissions: [...permissions, 'machine.user.profile.read'],
    limits: {calls: 5, steps: 256, concurrency: 1, timeout: 10000}}))
  const distribution = retainedOnly ? await buildAssembly(newer) : bytes
  const components = () => new HostComponents(undefined, undefined, undefined, entry ? [{targets: [entry.id], steps: [entry.id], contributes: {},
    component: new TestComponent<ComponentContribution, []>('host-entry', [], () => ({value: {bindings: [entry]}}))}] : [], [],
    [loading ? {package: Slow.package, contributes: Slow.contributes, load: async () => {
      if (gate) {entered.resolve(); await gate.promise}
      return Slow
    }} : Slow, ...hosting ? [Driver] : []])
  const originalStore = new MemoryStore(), originalOwner = await components().open()
  const original = await openAssembly(originalStore, bytes, originalOwner, keys, send, originalOwner.code)
  const hostingTargets = original.assembly.bindings.filter(binding => binding.id.startsWith('machine.service.') || binding.id.startsWith('machine.schedule.')).map(targetOf)
  const execution = await seedResetConversation(original.machine)
  let instance: string | undefined, preparation: string | undefined
  if (working) {
    preparation = await original.machine.prepare(packageBundle(buildComposition([{path: 'ready.md', content: `---
name: ready
description: Independent generation during supplier loading
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 32768, pending: 8}}
tools: []
---
Reply to the user's message.`}], 'ready'), {name: 'test/ready', version: '1'},
      {ready: {title: 'Ready', description: 'Controlled ready conversation', entry: 'ready'}}), permissions)
    await original.machine.selectInstallation('ready', 0, preparation)
    instance = await new Agents(original.machine, {limits: {calls: 4, steps: 256, concurrency: 1, timeout: 10000}}, new SystemClock())
      .open(agentId('ready', 'ready'))
    assert.equal(original.machine.inspect(instance).outcome, null, 'Reopen the original live instance without waiting for its allowance to expire')
    assert.equal(requests.length, 0)
  }
  const source = (await original.machine.state!.get('machine.configuration', 'source')).value
  const records = await Array.fromAsync(originalStore.read())
  await original.machine.close(); await originalOwner.close()
  const owner = await components().open(), restored = Promise.withResolvers<{url: string}>()
  gate = Promise.withResolvers<void>()
  let host: Host | undefined
  const reset = new Reset(directory, retainMachineSetup)
  let settled = false
  const opening = openAssembly(new MemoryStore(records), distribution, owner, keys, send, owner.code, undefined, undefined,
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
  return {bytes, distribution, execution, instance, preparation, requests, opening, hostingTargets, entered: entered.promise, cancelled: cancelled.promise,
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

test('a retained assembly restores its own source and takes only the permissions a newer app declares', {timeout: 20000}, async t => {
  const f = await fixture(t, {retainedOnly: true})
  await f.entered
  const history = await f.request('/executions/' + encodeURIComponent(f.execution) + '/history?after=0&limit=128')
  assert.equal(history.total, 100)
  assert.equal(history.records[0].content, 'Original user message 0')
  f.release()
  const {machine, assembly} = await f.opening
  assert.deepEqual({$ref: assembly.source.root}, f.source)
  assert.notDeepEqual({$ref: bundleRoot(f.distribution)}, f.source)
  assert.equal((await machine.value(assembly.source.root) as {implementation: string}).implementation, 'assembly-v1')
  assert.equal(assembly.limits.calls, 4, 'The retained declaration keeps its own limits')
  assert.ok((await new MachinePermissions(machine.state!).read()).permissions.includes('machine.user.profile.read'), 'The ceiling follows the newer app')
})

test('service and schedule observations are available while an unrelated component is still loading', {timeout: 20000}, async t => {
  const f = await fixture(t, {hosting: true})
  await f.entered
  assert.equal(f.settled(), false)
  // A separate observation request must not join the pending component.
  const deadline = Date.now() + 2000
  for (;;) {
    t.signal.throwIfAborted()
    const info = await f.request('/machine')
    if (info.resources.includes('services') && info.resources.includes('schedules')) break
    assert.ok(Date.now() < deadline, 'Independent service owners must be published without releasing the blocked component')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual((await f.request('/resources/services')).items, [])
  assert.ok(await f.request('/resources/schedules'))
  assert.equal(f.settled(), false)
  f.release()
  const {assembly} = await f.opening
  assert.deepEqual(assembly.bindings.filter(binding => binding.id.startsWith('machine.service.') || binding.id.startsWith('machine.schedule.')).map(targetOf), f.hostingTargets)
})

test('hosting captures the actual driver set before exposing service tools', {timeout: 20000}, async t => {
  const f = await fixture(t, {hosting: true, blockingDriver: true})
  await f.entered
  for (let attempt = 0; attempt < 5; attempt++) {
    const info = await f.request('/machine')
    assert.equal(info.resources.includes('services'), false, 'A pending driver cannot be omitted from the captured service contracts')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  // A read naming the unpublished channel joins initialization instead of a 404.
  const pending = f.request('/resources/services')
  await new Promise(resolve => setTimeout(resolve, 100))
  f.release()
  assert.deepEqual((await pending).items, [])
  const {assembly} = await f.opening
  assert.deepEqual(assembly.bindings.filter(binding => binding.id.startsWith('machine.service.') || binding.id.startsWith('machine.schedule.')).map(targetOf), f.hostingTargets)
  assert.deepEqual((await f.request('/resources/services')).items, [])
})

for (const boundary of ['activation', 'implementation'] as const) test(`the actual assembly accepts and answers an original ready conversation while unrelated ${boundary} is blocked`, {timeout: 20000}, async t => {
  const f = await fixture(t, {working: true, loading: boundary === 'implementation'})
  await f.entered
  assert.equal(f.settled(), false)
  const info = await f.request('/machine')
  assert.equal(info.initializing, true)
  const original = f.instance!
  const receipt = await f.request('/executions/' + encodeURIComponent(original) + '/messages', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({messages: [{id: 'independent', content: 'Reply while the other component loads'}]}),
  })
  assert.ok(receipt.executionId)
  for (;;) {
    t.signal.throwIfAborted()
    const page = await f.request('/instances/' + encodeURIComponent(original) + '/history?after=0&limit=64')
    if (page.records.some((record: {direction: string; content: unknown}) => record.direction === 'output'
      && JSON.stringify(record.content).includes('Independent ready answer'))) break
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(f.requests.length, 1, 'Only the explicitly delivered input runs the controlled model')
  assert.equal(f.settled(), false, 'The ready conversation cannot release the unrelated acquisition')
  const components = await f.request('/resources/components')
  assert.equal(components.activation.bindings.find((item: {id: string}) => item.id === 'slow').status, 'pending')
  f.release(); await f.opening
  assert.equal(f.requests.length, 1)
  assert.equal((await f.request('/instances/' + encodeURIComponent(original))).id, original)
})

for (const hosting of [false, true]) test(`closing a readable host cancels pending component acquisition before joining it, hosting=${hosting}`, {timeout: 20000}, async t => {
  const f = await fixture(t, {hosting})
  await f.entered
  const closing = f.close()
  await f.cancelled
  await closing
  await assert.rejects(f.opening, /closing|unavailable|aborted/i)
})

test('a configured host Step can remain pending without refusing the readable assembly', {timeout: 20000}, async t => {
  const entry: Binding = {id: 'restored-step', version: '1', definition: {name: 'restored-step', description: 'Return the original input'},
    step: ({input}) => ({state: null, consume: [], calls: [], result: {status: 'completed', content: input ?? null}})}
  const f = await fixture(t, {entry})
  await f.entered
  assert.equal(f.settled(), false)
  assert.equal((await f.request('/machine')).initializing, true)
  assert.equal((await f.request('/executions/' + encodeURIComponent(f.execution) + '/history?after=0&limit=128')).total, 100)
  f.release()
  const {machine, assembly} = await f.opening
  assert.equal(assembly.entry?.target, entry.id)
  const execution = await machine.start(assembly.entry!.target, 'Original configured Step', assembly.entry!.permissions,
    {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(execution, t.signal), {status: 'completed', content: 'Original configured Step'})
})

test('Reset during initialization cancels its supplier and captures setup before its sole History owner closes', {timeout: 20000}, async t => {
  const f = await fixture(t, {resettable: true})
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
