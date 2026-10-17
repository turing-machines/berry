import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Host } from '../composition/host.ts'
import { developmentAccess } from '../composition/development.ts'
import { Server } from '../server/http.ts'
import { Agents } from '../machine/agents.ts'
import { Machine } from '../machine/machine.ts'
import { Installations } from '../machine/installations.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle } from '../machine/memory/bundle.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Binding } from '../machine/control/step.ts'
import { limits, program, setup } from './helpers.ts'
import { token } from './fixtures/server-bindings.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'

const chat: Binding = {
  id: 'chat', version: '1', definition: { name: 'chat', description: 'Independent retained conversation' },
  port: { input: true, output: true, limits: { messages: 32, bytes: 16384, pending: 8 } },
  step: ({ state, messages }) => ({ state, calls: [], consume: [], wait: true,
    consumeMessages: messages.map(message => message.id),
    updates: messages.map(message => ({ kind: 'message', content: message.content })) }),
  resume: ({ state }) => state,
}
const entry = { target: 'chat', permissions: [], conversation: true as const }
const configuration = { entry, token, limits: { calls: 8, steps: 32, concurrency: 2, timeout: 20000 } }
async function until(predicate: () => boolean) {
  for (let count = 0; count < 200; count++) { if (predicate()) return; await delay(5) }
  assert.fail('Expected accepted state was not reached')
}

test('host drives non-HTTP starts and survives independent listener restart; shutdown joins listeners and storage', async t => {
  const clock = new SystemClock(), store = new MemoryStore()
  const history = await History.open(store, () => 'hosting'), bindings = new Bindings([chat])
  const control = await Control.open(history, bindings, clock, 2)
  const machine = await hostAgentMachine({history, control, bindings}, entry), agents = new Agents(machine, configuration, clock)
  Object.defineProperty(machine, 'executions', { get() { throw new Error('Unbounded enumeration is forbidden') } })
  const host = new Host(machine, configuration, clock)
  t.after(() => host.close())
  const other = new Server(machine, agents, { token, limits: configuration.limits }, clock)
  host.attach(other)
  const url = await other.listen()
  await host.listen()
  const id = await agents.open(hostAgentId('chat'))
  await until(() => machine.inspect(id).waitingInput)
  await host.server.close()
  assert.equal(machine.available, true)
  await machine.send(id, { id: 'survived', content: 'Listener independence' })
  await until(() => machine.inspect(id).ports[id]!.records.some(record => record.direction === 'output'))
  const response = await fetch(url + '/machine', { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).executionId, id)
  const replacement = new Server(machine, agents, { token, limits: configuration.limits }, clock)
  host.attach(replacement)
  await replacement.listen()
  await host.close()
  await Promise.all([host.closed, other.closed, replacement.closed])
  assert.equal(machine.available, false)
  assert.equal(machine.inspect(id).outcome, null, 'Host shutdown preserves bounded work for recovery')
})

test('two sessions keep independent input, cancellation and continuation through HTTP and recovery', async t => {
  const clock = new SystemClock(), store = new MemoryStore()
  const history = await History.open(store, () => 'sessions'), bindings = new Bindings([chat])
  const control = await Control.open(history, bindings, clock, 2)
  const machine = await hostAgentMachine({history, control, bindings}, entry)
  const host = new Host(machine, configuration, clock), url = await host.listen()
  t.after(() => host.close())
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(3000) })
    assert.ok(response.ok, `${path}: ${response.status}`)
    return response.json()
  }
  const startPath = `/agents/${encodeURIComponent(hostAgentId('chat'))}/sessions`
  const first = await request(startPath, { requestId: 'first' })
  const second = await request(startPath, { requestId: 'second' })
  assert.notEqual(first.sessionId, second.sessionId)
  assert.deepEqual(await request(startPath, { requestId: 'first' }), first)
  await machine.send(first.executionId, { id: 'input', content: 'First input' })
  await machine.send(second.executionId, { id: 'input', content: 'Second input' })
  await until(() => [first, second].every(item => machine.inspect(item.executionId).ports[item.executionId]!.records.some(record => record.direction === 'output')))
  await machine.cancel(first.executionId)
  // Input continues the cancelled session in a new execution of the same thread.
  const resumed = await request(`/threads/${encodeURIComponent(first.sessionId)}/messages`, {messages: [{id: 'continued', content: 'Continued input'}]})
  assert.notEqual(resumed.executionId, first.executionId)
  assert.equal(machine.queries.thread(resumed.executionId), first.sessionId)
  assert.equal(machine.inspect(second.executionId).outcome, null)
  const sessions = await request('/sessions?limit=1')
  assert.equal(sessions.items.length, 1)
  assert.equal(sessions.items[0].executionId, resumed.executionId)
  const opened = await request(`/threads/${encodeURIComponent(first.sessionId)}`)
  assert.equal(opened.executionId, resumed.executionId)
  await host.close()
  const records = await Array.fromAsync(store.read())
  const restoredHistory = await History.open(new MemoryStore(records), () => 'unused'), restoredBindings = new Bindings([chat])
  const restoredControl = await Control.open(restoredHistory, restoredBindings, clock, 2)
  const restored = await hostAgentMachine({history: restoredHistory, control: restoredControl, bindings: restoredBindings}, entry)
  t.after(() => restored.close())
  const agents = new Agents(restored, configuration, clock)
  assert.equal(agents.session(first.sessionId).executionId, resumed.executionId)
  assert.equal(agents.session(second.sessionId).executionId, second.executionId)
  assert.equal((await agents.sessions()).items.length, 2)
  for (const [session, expected] of [[first, 'First input'], [second, 'Second input']] as const) {
    const output = restored.inspect(session.executionId).ports[session.executionId]!.records.find(record => record.direction === 'output')!
    assert.equal(await restored.value(output.content), expected)
  }
})

test('finite exports create sessions independently of conversation support', async t => {
  const f = await setup([program(() => ({ state: null, calls: [], consume: [], result: { status: 'completed', content: [] } }))])
  const entry = { target: 'main', permissions: [] }
  const machine = await hostAgentMachine(f, entry), agents = new Agents(machine, { ...configuration, entry }, f.clock)
  t.after(() => machine.close())
  await assert.rejects(agents.open(hostAgentId('main')), /conversation/)
  const id = await agents.start(hostAgentId('main'), undefined, 'finite')
  assert.equal(agents.session(id).conversation, false)
  assert.equal((await machine.run(id)).status, 'completed')
  assert.equal(agents.session(id).outcome!.status, 'completed')
})

test('loader receives frozen configured resources without publication authority; rejection leaves no bindings', async t => {
  const history = await History.open(new MemoryStore(), () => 'loader'), resources = new Bindings([chat])
  t.after(() => history.close())
  const installed = await Installations.open(history, resources), memory = new Memory(), root = memory.put('proposal')
  let invoked = false
  await installed.bind((_read, _root, _permissions, supplied) => {
    invoked = true
    assert.equal('prepare' in supplied, false)
    assert.equal(Object.isFrozen(supplied), true)
    assert.equal(Object.isFrozen(supplied[0]), true)
    assert.throws(() => { (supplied as Binding[]).push(chat) }, TypeError)
    throw new Error('Rejected proposal')
  })
  const revision = history.revision
  await assert.rejects(installed.prepare(exportBundle(memory, root), []), /Rejected proposal/)
  assert.equal(invoked, true)
  assert.equal(history.revision, revision)
  assert.deepEqual(resources.targets.map(target => target.id), ['chat'])
  assert.deepEqual(installed.entries, [])
})

test('queries reconstruct only the selected execution, page results, and survive an observer throwing', async t => {
  const f = await setup([program(() => ({ state: null, calls: [], consume: [], result: { status: 'completed', content: [] } }))])
  const machine = new Machine(f.control)
  t.after(() => machine.close())
  let notifications = 0
  machine.watch(() => { notifications++; throw new Error('Broken observer') })
  const id = await machine.start('main', undefined, [], limits, 'original'), revision = machine.revision
  const initial = machine.inspect(id)
  await machine.run(id)
  for (let count = 0; count < 150; count++) {
    const other = await machine.start('main', undefined, [], limits)
    await machine.run(other)
  }
  let reads = 0
  const read = f.history.read.bind(f.history)
  f.history.read = sequences => { reads += sequences.length; return read(sequences) }
  Object.defineProperty(f.history, 'commits', { get() { throw new Error('Full journal enumeration is forbidden') } })
  Object.defineProperty(machine, 'executions', { get() { throw new Error('Full execution enumeration is forbidden') } })
  assert.deepEqual(await machine.inspect(id, revision), initial)
  assert.equal(reads, 1, 'Unrelated commits are not reconstructed')
  reads = 0
  const signal = new AbortController().signal, before = machine.revision
  const firstEvents = await machine.queries.events(id, {signal, limit: 1})
  assert.deepEqual(firstEvents.events.map(event => event.type), ['execution.started'])
  assert.equal(firstEvents.more, true)
  const lastEvents = await machine.queries.events(id, {signal, after: firstEvents.cursor, limit: 1})
  assert.deepEqual(lastEvents.events.map(event => event.type), ['execution.stepped', 'execution.completed'])
  assert.equal(lastEvents.more, false)
  assert.equal(reads, 2, 'Event pages read only this execution and keep atomic commits together')
  assert.equal(machine.revision, before)
  assert.deepEqual((await machine.queries.events(id, {signal, after: lastEvents.cursor})).events, [])
  await assert.rejects(machine.queries.events(id, {signal, after: lastEvents.cursor + 1}), /page/)
  await assert.rejects(machine.queries.events(id, {signal: AbortSignal.abort()}), /abort/i)

  assert.equal(machine.queries.request('original'), id)
  assert.equal(notifications, 1)
  const page = machine.queries.list({ limit: 128 })
  assert.equal(page.items.length, 128)
  assert.equal(page.more, true)
  assert.equal(machine.queries.list({ after: page.cursor }).items.length, 23)
  assert.throws(() => machine.queries.list({ limit: 129 }), /page/)
  assert.deepEqual(Object.keys(developmentAccess(machine)).sort(), ['admit', 'checkInstallation', 'executionOrigin', 'export', 'inspect', 'installations', 'invoke', 'observe', 'prepare', 'queries', 'selectInstallation', 'selections'])
  assert.deepEqual(Object.keys(developmentAccess(machine).queries).sort(), ['atCall', 'request'])
  assert.equal(Object.isFrozen(developmentAccess(machine)), true)
})

test('composition materialization has value and byte bounds without altering retained content', async t => {
  const history = await History.open(new MemoryStore(), () => 'bounded-loading'), memory = new Memory()
  t.after(() => history.close())
  const leaf = memory.put('retained payload'), root = memory.put({ child: reference(leaf) }), bytes = exportBundle(memory, root)
  await history.admit(bytes)
  const revision = history.revision
  await assert.rejects(history.load(root, { bytes: bytes.length, values: 1 }), /value limit/)
  await assert.rejects(history.load(root, { bytes: bytes.length - 1, values: 2 }), /byte limit/)
  assert.equal(history.revision, revision)
  assert.deepEqual(exportBundle(await history.load(root, { bytes: bytes.length, values: 2 }), root), bytes)
})
