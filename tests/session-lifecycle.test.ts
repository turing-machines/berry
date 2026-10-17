import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Agents} from '../machine/agents.ts'
import {State} from '../machine/history/state.ts'
import {Services} from '../machine/services.ts'
import {Installations} from '../machine/installations.ts'
import {Machine} from '../machine/machine.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {flush, program, setup, tool} from './helpers.ts'
import {hostAgentId, hostAgentLoader, hostAgentMachine} from './fixtures/host-agent.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

const port = {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
const allowance = {calls: 16, steps: 64, concurrency: 2, timeout: 60000}

test('session lifetime follows continuation capability independently of conversation UI and survives recovery', async t => {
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
  assert.equal(agents.session(id).conversation, false)
  assert.equal(agents.session(id).status, 'running')
  await first.control.pump()
  const idleAt = machine.revision
  assert.equal(agents.session(id).status, 'idle')
  assert.equal(machine.inspect(id).status, 'idle')
  assert.ok(Object.isFrozen(machine.inspect(id)))
  assert.equal((await machine.observe(id, {signal: AbortSignal.timeout(1000)})).status, 'idle')
  assert.equal(machine.revision, idleAt, 'Status reads never append a lifecycle record')

  await machine.send(id, {id: 'event', content: {photo: 'reference'}})
  assert.equal(machine.inspect(id).waitingInput, true)
  assert.equal(agents.session(id).status, 'running', 'Pending input is work even before the next step')
  await first.control.pump()
  assert.equal(machine.inspect(id).waitingInput, true)
  assert.equal(agents.session(id).status, 'running', 'Waiting and a live call can coexist')
  reply.resolve({isError: false, content: 'done'})
  for (let n = 0; n < 20 && !machine.inspect(id).inbox.length; n++) await flush()
  assert.ok(machine.inspect(id).inbox.length)
  assert.equal(agents.session(id).status, 'running', 'Unconsumed results still require a step')
  await first.control.pump()
  assert.equal(agents.session(id).status, 'idle')
  assert.equal((await machine.inspect(id, idleAt)).status, 'idle', 'Historical status uses historical facts')

  await machine.cancel(id)
  assert.equal(machine.inspect(id).status, 'cancelled')
  assert.equal(agents.session(id).outcome?.status, 'cancelled')
  assert.equal(agents.session(id).status, 'idle', 'Stopping bounded work preserves a continuing session')
  const records = await Array.fromAsync(first.store.read())
  await machine.close()
  const missing = await setup([], new MemoryStore(records), first.clock)
  const unavailable = await hostAgentMachine(missing, configuration.entry)
  const missingAgents = new Agents(unavailable, configuration, first.clock)
  assert.equal(missingAgents.session(id).available, false)
  assert.equal(missingAgents.session(id).acceptsInput, false)
  assert.match(missingAgents.session(id).reason!, /binding is unavailable/)
  assert.equal(missingAgents.session(id).status, 'unknown', 'Missing bindings cannot prove termination or continuation')
  await unavailable.close()
  const restored = await setup(bindings, new MemoryStore(records), first.clock)
  const reopened = await hostAgentMachine(restored, configuration.entry), restoredAgents = new Agents(reopened, configuration, first.clock)
  t.after(() => reopened.close())
  assert.equal(restoredAgents.session(id).status, 'idle')
  assert.equal(reopened.canResume(id), true)
  const next = await reopened.resume(id, {calls: 16, steps: 64, concurrency: 2, deadline: first.clock.now() + 60000})
  assert.notEqual(next, id)
  assert.equal(restoredAgents.session(id).executionId, next)
  assert.equal(restoredAgents.session(id).status, 'idle')
  assert.equal(await reopened.value(reopened.inspect(next).state!), 1)
  assert.equal(reopened.inspect(id).outcome?.status, 'cancelled', 'Continuation never rewrites the previous outcome')
})

test('conversation metadata cannot keep a finite session alive or authorize continuation', async t => {
  const fixture = await setup([{...program(() => ({state: null, consume: [], calls: [], result: {status: 'completed', content: []}})), port}])
  const entry = {target: 'main', permissions: [], conversation: true as const}
  const machine = await hostAgentMachine(fixture, entry)
  const agents = new Agents(machine, {entry, limits: allowance}, fixture.clock)
  t.after(() => machine.close())
  const id = await agents.start(hostAgentId('main'), undefined, 'finite')
  await machine.run(id)
  assert.equal(agents.session(id).conversation, true)
  assert.equal(agents.session(id).status, 'terminated')
  assert.equal(agents.session(id).acceptsInput, false)
  assert.match(agents.session(id).reason!, /session has ended/)
  assert.equal(agents.session(id).outcome?.status, 'completed')
  assert.equal(machine.canResume(id), false)
  await assert.rejects(machine.resume(id, {calls: 16, steps: 64, concurrency: 2, deadline: fixture.clock.now() + 60000}), /does not support continuation/)
  const revision = machine.revision
  assert.equal((await agents.sessions()).items[0]!.id, id, 'Terminated work stays inspectable')
  assert.equal(machine.revision, revision)
})

test('a detached service retains its own lifecycle after its initiating session completes', async t => {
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
  assert.equal(agents.session(id).status, 'terminated')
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
  const beforeChild = agents.session(id)
  first.clock.time += 50
  await first.control.pump()
  assert.ok(agents.session(id).revision > beforeChild.revision)
  assert.equal(agents.session(id).updatedAt, first.clock.time)
  assert.equal(agents.session(id).startedAt, 1000)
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

const answering: Binding = {...program(({state, messages}) => ({state: [...(state ?? []) as string[], ...messages.map(item => String(item.content))],
  consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true,
  updates: messages.map(item => ({kind: 'message' as const, content: 'Answered ' + String(item.content)}))})), port, resume: ({state}) => state}
const conversation = {target: 'main', permissions: [], conversation: true as const}

async function openConversation() {
  const first = await setup([answering])
  const machine = await hostAgentMachine(first, conversation)
  const id = await new Agents(machine, {entry: conversation, limits: allowance}, first.clock).start(hostAgentId('main'), undefined, 'open')
  await first.control.pump()
  assert.equal(machine.inspect(id).status, 'idle')
  const records = await Array.fromAsync(first.store.read())
  await machine.close()
  return {id, records, clock: first.clock}
}

// Incident 2026-10-16: a start whose preparation threw during activation
// finished the person's open conversation as failed. The missing binding
// describes that start; the conversation waits for it and keeps its input.
for (const start of ['activation throws', 'binding absent'] as const) test(`an open conversation waits through a start without its binding and continues on the next: ${start}`, async t => {
  const {id, records, clock} = await openConversation(), configuration = {entry: conversation, limits: allowance}
  const next = await setup([], new MemoryStore(records), clock)
  const state = new State(next.history), installations = await Installations.open(next.history, next.bindings, state, true)
  const waiting = new Machine(next.control, installations, state), agents = new Agents(waiting, configuration, clock)
  t.after(() => waiting.close())
  if (start === 'activation throws') await assert.rejects(installations.bind(() => {throw new Error('Cannot retain this service driver')}), /Cannot retain/)
  else await installations.bind(hostAgentLoader)
  await next.control.pump()
  assert.equal(waiting.inspect(id).outcome, null, 'A binding missing on this start is not an outcome of the conversation')
  assert.equal(agents.session(id).status, 'idle')
  assert.equal(agents.session(id).acceptsInput, false)
  if (start === 'binding absent') {
    assert.equal(agents.session(id).available, false)
    assert.match(agents.session(id).reason!, /Host fixture binding is unavailable/, 'The agent names why it is unavailable')
    await agents.send(id, {id: 'meanwhile', content: 'Kept while waiting'}, {...allowance, deadline: clock.now() + allowance.timeout})
    await next.control.pump()
    assert.deepEqual(waiting.inspect(id).ports[id]!.pending, ['meanwhile'], 'Input admitted while waiting is retained')
    assert.equal(waiting.inspect(id).outcome, null)
  }
  const waited = await Array.fromAsync(next.store.read())
  await waiting.close()
  const restored = await setup([answering], new MemoryStore(waited), clock)
  const reopened = await hostAgentMachine(restored, conversation)
  t.after(() => reopened.close())
  await restored.control.pump()
  const view = reopened.inspect(id), session = new Agents(reopened, configuration, clock).session(id)
  assert.equal(view.outcome, null)
  assert.equal(session.status, 'idle')
  assert.equal(session.acceptsInput, true)
  assert.deepEqual(await reopened.value(view.state!), start === 'binding absent' ? ['Kept while waiting'] : [])
  assert.deepEqual((await reopened.read(id)).records.filter(record => record.direction === 'output').map(record => record.content),
    start === 'binding absent' ? ['Answered Kept while waiting'] : [], 'Retained input is answered exactly once')
})

test('a conversation waiting for its program follows a new preparation of its agent', async t => {
  const {id, records, clock} = await openConversation(), configuration = {entry: conversation, limits: allowance}
  // This start supplies another implementation under the same public name, never the recorded one.
  const replacement = {...answering, version: '2'}
  const next = await setup([replacement], new MemoryStore(records), clock)
  const machine = await hostAgentMachine(next, conversation), agents = new Agents(machine, configuration, clock)
  t.after(() => machine.close())
  await next.control.pump()
  assert.equal(machine.inspect(id).outcome, null, 'A changed implementation is neither substituted nor recorded as a failure')
  assert.equal(agents.session(id).available, false)
  const retained = machine.installations[0]!.installation
  const root = await machine.prepare(await machine.export(retained.package?.$ref ?? retained.composition.$ref), retained.permissions)
  await machine.selectInstallation('host', machine.selections[0]!.version, root)
  assert.equal(agents.session(id).available, true, 'Its agent is available again, so the conversation follows it')
  assert.equal(await agents.follow(id), true)
  const successor = machine.queries.latest(id)
  assert.notEqual(successor, id)
  assert.deepEqual(await machine.outcome(machine.inspect(id).outcome!), {status: 'cancelled', content: {reason: 'configuration-applied-at-idle-boundary'}})
  assert.deepEqual(machine.inspect(successor).target, targetOf(replacement))
  await agents.send(id, {id: 'after', content: 'After update'}, {...allowance, deadline: clock.now() + allowance.timeout})
  await next.control.pump()
  assert.deepEqual(await machine.value(machine.inspect(successor).state!), ['After update'])
  assert.equal(agents.session(id).status, 'idle')
})
