import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Agents} from '../machine/agents.ts'
import {State} from '../machine/history/state.ts'
import {Services} from '../machine/services.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {flush, program, setup, tool} from './helpers.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

const port = {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
const allowance = {calls: 16, steps: 64, concurrency: 2, timeout: 60000}

test('instance lifetime follows continuation capability independently of conversation UI and survives recovery', async t => {
  const reply = Promise.withResolvers<ToolResult>()
  const resident: Binding = {...program(({state, messages, results}) => ({
    state: Number(state ?? 0) + results.length, consume: results.map(item => item.id),
    consumeMessages: messages.map(item => item.id),
    calls: messages.map(item => ({target: 'echo', args: item.content})), wait: true,
  })), port, resume: ({state}) => state}
  const bindings = [resident, tool(async () => reply.promise)]
  const first = await setup(bindings)
  const configuration = {entry: {target: 'main', permissions: ['echo']}, limits: allowance}
  const machine = await hostAgentMachine(first, configuration.entry)
  const agents = new Agents(machine, configuration, first.clock)
  t.after(async () => { reply.resolve({isError: false, content: 'done'}); await machine.close() })
  const id = await agents.start(hostAgentId('main'), undefined, 'resident')
  assert.equal(agents.instance(id).conversation, false)
  assert.equal(agents.instance(id).status, 'running')
  await first.control.pump()
  const idleAt = machine.revision
  assert.equal(agents.instance(id).status, 'idle')
  assert.equal(machine.inspect(id).status, 'idle')
  assert.ok(Object.isFrozen(machine.inspect(id)))
  assert.equal((await machine.observe(id, {signal: AbortSignal.timeout(1000)})).status, 'idle')
  assert.equal(machine.revision, idleAt, 'Status reads never append a lifecycle record')

  await machine.send(id, {id: 'event', content: {photo: 'reference'}})
  assert.equal(machine.inspect(id).waitingInput, true)
  assert.equal(agents.instance(id).status, 'running', 'Pending input is work even before the next step')
  await first.control.pump()
  assert.equal(machine.inspect(id).waitingInput, true)
  assert.equal(agents.instance(id).status, 'running', 'Waiting and a live call can coexist')
  reply.resolve({isError: false, content: 'done'})
  for (let n = 0; n < 20 && !machine.inspect(id).inbox.length; n++) await flush()
  assert.ok(machine.inspect(id).inbox.length)
  assert.equal(agents.instance(id).status, 'running', 'Unconsumed results still require a step')
  await first.control.pump()
  assert.equal(agents.instance(id).status, 'idle')
  assert.equal((await machine.inspect(id, idleAt)).status, 'idle', 'Historical status uses historical facts')

  await machine.cancel(id)
  assert.equal(machine.inspect(id).status, 'cancelled')
  assert.equal(agents.instance(id).outcome?.status, 'cancelled')
  assert.equal(agents.instance(id).status, 'idle', 'Stopping bounded work preserves a continuing instance')
  const records = await Array.fromAsync(first.store.read())
  await machine.close()
  const missing = await setup([], new MemoryStore(records), first.clock)
  const unavailable = await hostAgentMachine(missing, configuration.entry)
  const missingAgents = new Agents(unavailable, configuration, first.clock)
  assert.equal(missingAgents.instance(id).available, false)
  assert.equal(missingAgents.instance(id).acceptsInput, false)
  assert.match(missingAgents.instance(id).reason!, /binding is unavailable/)
  assert.equal(missingAgents.instance(id).status, 'unknown', 'Missing bindings cannot prove termination or continuation')
  await unavailable.close()
  const restored = await setup(bindings, new MemoryStore(records), first.clock)
  const reopened = await hostAgentMachine(restored, configuration.entry), restoredAgents = new Agents(reopened, configuration, first.clock)
  t.after(() => reopened.close())
  assert.equal(restoredAgents.instance(id).status, 'idle')
  assert.equal(reopened.canResume(id), true)
  const next = await restoredAgents.resume(id)
  assert.notEqual(next, id)
  assert.equal(restoredAgents.instance(id).executionId, next)
  assert.equal(restoredAgents.instance(id).status, 'idle')
  assert.equal(await reopened.value(reopened.inspect(next).state!), 1)
  assert.equal(reopened.inspect(id).outcome?.status, 'cancelled', 'Continuation never rewrites the previous outcome')
})

test('conversation metadata cannot keep a finite instance alive or authorize continuation', async t => {
  const fixture = await setup([{...program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: []}})), port}])
  const entry = {target: 'main', permissions: [], conversation: true as const}
  const machine = await hostAgentMachine(fixture, entry)
  const agents = new Agents(machine, {entry, limits: allowance}, fixture.clock)
  t.after(() => machine.close())
  const id = await agents.start(hostAgentId('main'), undefined, 'finite')
  await machine.run(id)
  assert.equal(agents.instance(id).conversation, true)
  assert.equal(agents.instance(id).status, 'terminated')
  assert.equal(agents.instance(id).acceptsInput, false)
  assert.match(agents.instance(id).reason!, /does not support continuation/)
  assert.equal(agents.instance(id).outcome?.status, 'completed')
  assert.equal(machine.canResume(id), false)
  await assert.rejects(agents.resume(id), /does not support continuation/)
  const revision = machine.revision
  assert.equal((await agents.instances()).items[0]!.id, id, 'Terminated work stays inspectable')
  assert.equal(machine.revision, revision)
})

test('a detached service retains its own lifecycle after its initiating instance completes', async t => {
  let services: Services
  let serviceId = ''
  const fixture = await setup([
    program(({state, results}) => state === null
      ? {state: 'started', consume: [], calls: [{target: 'echo'}]}
      : {state, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: []}}),
    tool(async () => {
      const receipt = await services.start('Resident', 'process', {}, 'resident')
      serviceId = receipt.id
      return {isError: false, content: receipt}
    }),
  ])
  services = new Services(new State(fixture.history), [{name: 'process', version: 'test',
    validate: async () => {}, start: async () => ({read: () => ({listening: true}), close: async () => {}})}], clock)
  const entry = {target: 'main', permissions: ['echo']}
  const machine = await hostAgentMachine(fixture, entry)
  const agents = new Agents(machine, {entry, limits: allowance}, fixture.clock)
  t.after(async () => { await services.close(); await machine.close() })
  const id = await agents.start(hostAgentId('main'), undefined, 'launcher')
  await machine.run(id)
  assert.equal(agents.instance(id).status, 'terminated')
  assert.equal((await services.list() as any[])[0].status, 'running')
  const outcome = machine.inspect(id).outcome
  await services.stop(serviceId)
  assert.equal((await services.list() as any[])[0].status, 'stopped')
  assert.deepEqual(machine.inspect(id).outcome, outcome)
})

test('retained work derives bounded previews and descendant activity from history without IO side effects', async t => {
  const root = {...program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: 'child'}]}
    : {state, consume: results.map(item => item.id), calls: [], wait: true}), port, resume: ({state}: {state: import('../machine/memory/value.ts').Json}) => state}
  const child = program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: []}}), 'child')
  const first = await setup([root, child])
  const config = {entry: {target: 'main', permissions: ['child']}, limits: allowance}
  const machine = await hostAgentMachine(first, config.entry)
  const agents = new Agents(machine, config, first.clock)
  t.after(() => machine.close())
  const id = await agents.start(hostAgentId('main'), undefined, 'activity')
  await machine.send(id, {id: 'photo', content: {parts: [{text: 'Build  my\nphoto diary'}, {mediaType: 'image/png', raw: 'AAAA'.repeat(2000), filename: 'meal.png'}]}})
  const beforeChild = agents.instance(id)
  first.clock.time += 50
  await first.control.pump()
  assert.ok(agents.instance(id).revision > beforeChild.revision)
  assert.equal(agents.instance(id).updatedAt, first.clock.time)
  assert.equal(agents.instance(id).startedAt, 1000)
  const revision = machine.revision
  const described = await agents.describe(id)
  assert.equal(described.preview, 'Build my photo diary [meal.png]')
  assert.equal(described.conversation, false)
  assert.equal(described.acceptsInput, true)
  assert.equal(machine.revision, revision, 'Descriptions only read accepted values')
  await machine.cancel(id)
  const final = await agents.describe(id), records = await Array.fromAsync(first.store.read())
  const restored = await setup([root, child], new MemoryStore(records), first.clock)
  const reopened = await hostAgentMachine(restored, config.entry)
  t.after(() => reopened.close())
  assert.deepEqual(await new Agents(reopened, config, first.clock).describe(id), final, 'Replayed projection is identical')
})
