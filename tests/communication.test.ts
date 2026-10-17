import {testLog} from './diagnostics.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Communication, communicationNames, type ConfiguredExecutions} from '../composition/communication.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FaultStore, TestClock, flush, limits} from './helpers.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {portMessage} from '../adapters/models/format.ts'
import type {Store} from '../machine/history/store.ts'
import {compose} from '../composition/compose.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import {sessionOpening, agentId, Agents} from '../machine/agents.ts'

const port = {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
const controls = new WeakMap<Machine, Control>()
const driver: Binding = {id: 'driver', version: '1', definition: {name: 'driver', description: 'A caller independent of the assistant'}, port,
  step: ({input, state, results, messages}) => {
    const request = input as {tool: string; args: Json; resident?: boolean}
    if (state === null) return {state: {}, consume: [], calls: [{target: request.tool, args: request.args}]}
    const result = results[0]?.outcome
    return {state: result ?? state, consume: results.map(item => item.id), calls: [], consumeMessages: messages.map(item => item.id),
      ...(request.resident ? {wait: true} : {result: {status: 'completed', content: result ?? state}})}
  },
  resume: ({state}) => state,
}
const worker: Binding = {id: 'worker', version: '1', definition: {name: 'worker', description: 'Retained independent work'}, port,
  step: ({input, state, messages}) => {
    if (!messages.length) return {state, consume: [], calls: [], wait: true}
    return {state: messages, consume: [], calls: [], consumeMessages: messages.map(item => item.id),
      ...(input === 'filtered-output' ? {updates: [
        ...Array.from({length: 20}, () => ({kind: 'message' as const, content: 'fragment'})),
        {kind: 'message' as const, content: {type: 'application.reply', value: 7}},
      ]} : {}),
      result: {status: 'completed', content: {input: input ?? null, messages}}}
  }, resume: ({state}) => state,
}
const replier: Binding = {id: 'replier', version: '1', definition: {name: 'replier', description: 'Reply through the same granted transport'}, port,
  step: ({state, messages, results}) => {
    if (results.length) return {state, calls: [], consume: results.map(result => result.id), result: {status: 'completed', content: results[0]!.outcome}}
    const message = messages[0]
    if (!message) return {state, calls: [], consume: [], wait: true}
    assert.ok(message.source && 'thread' in message.source)
    return {state: message.id, calls: [{target: "machine.thread.send", args: {thread: message.source!.thread, correlation: message.id, content: 'Explicit answer'}}],
      consume: [], consumeMessages: [message.id]}
  },
}
async function fixture(store: Store = new MemoryStore(), capacity = 1, configured?: ConfiguredExecutions) {
  const clock = new TestClock()
  const log = testLog()
  const history = await History.open(store, () => 'communication-test', {log}), bindings = new Bindings([])
  const control = await Control.open(history, bindings, clock, capacity, log)
  const machine = new Machine(control, undefined, new State(history))
  controls.set(machine, control)
  const communication = new Communication(machine, clock, [...communicationNames, 'worker', 'driver', 'replier'], configured ?? {version: 'test', entries: () => [
    {name: 'worker', target: 'worker', permissions: []}, {name: 'driver', target: 'driver', permissions: [...communicationNames]},
    {name: 'replier', target: 'replier', permissions: ["machine.thread.send"]},
  ]})
  bindings.prepare([driver, worker, replier, {...worker, id: 'private', definition: {name: 'private', description: 'Private work'}}, ...communication.bindings])()
  return {machine, communication, clock}
}
async function call(machine: Machine, tool: string, args: Json, resident = false, permissions: readonly string[] = communicationNames) {
  const id = await machine.start('driver', {tool, args, resident}, [...permissions], {...limits, concurrency: 1})
  await eventually(async () => { await controls.get(machine)!.pump(); return !!machine.inspect(id).calls[0]?.outcome })
  await controls.get(machine)!.pump()
  const view = machine.inspect(id)
  return {id, call: view.calls[0]!, result: await machine.outcome(view.calls[0]!.outcome!)}
}
async function eventually(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await flush() }
  assert.fail('Expected recorded transition')
}

test('keyed public openings share the original input receipt across concurrency and a new source selection; delegated work opens its own session', async t => {
  const clock = new TestClock(), grants = [...communicationNames]
  const load: CompositionLoader = (_read, _root, permissions, resources) => ({
    bindings: [...resources.filter(binding => permissions.includes(binding.id)), worker],
    exports: [{name: 'worker', target: worker.id, permissions, conversation: true}],
  })
  let communication!: Communication
  const machine = await compose(new MemoryStore(), machine => {
    communication = new Communication(machine, clock, grants)
    return [driver, ...communication.bindings]
  }, 4, {clock, load})
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const memory = new Memory(), content = exportBundle(memory, memory.put({worker: true}))
  const packaged = (version: string) => packageBundle(content, {name: 'test/keyed', version}, {worker: {entry: 'worker', title: 'Worker', description: 'Native-independent keyed conversation'}})
  const first = await machine.prepare(packaged('1'), [])
  await machine.selectInstallation('chosen', 0, first)
  const agents = new Agents(machine, {limits: {calls: 64, steps: 256, concurrency: 4, timeout: 60000}}, clock)
  const agent = agentId('chosen', 'worker'), input = {type: 'application.open', reference: 'same-work'}
  const opened = await Promise.all(Array.from({length: 8}, () => agents.open(agent, input)))
  assert.equal(new Set(opened).size, 1)
  const original = machine.inspect(opened[0]!)
  const selection = machine.selections.find(item => item.id === 'chosen')!
  const second = await machine.prepare(packaged('2'), [])
  await machine.selectInstallation('chosen', selection.version, second)
  assert.equal(await agents.open(agent, input), original.id)
  assert.deepEqual(machine.inspect(original.id), original)
  // Work another session delegates opens a session of its own, never the person's.
  const id = await machine.start('driver', {tool: 'machine.session.open', args: {agent, input}}, grants, limits)
  await machine.run(id)
  const delegated = ((await machine.details(id)).calls[0]!.outcome?.content as {session: string}).session
  assert.notEqual(delegated, original.id)
  assert.equal(sessionOpening(machine.inspect(delegated).requestId), 'delegation')
  const other = await agents.open(agent, {...input, reference: 'different-work'})
  assert.notEqual(other, original.id)
})

test('communication captures the configured reader without replacing its live owner', async t => {
  const configured = {version: 'original', available: true,
    entries() {return this.available ? [{name: 'worker', target: 'worker', permissions: [] as string[]}] : []}}
  const {machine, communication} = await fixture(new MemoryStore(), 1, configured)
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const before = communication.delegated(['worker']).configurations
  configured.version = 'replacement'
  configured.entries = () => [{name: 'worker', target: 'worker', permissions: ['private']}]
  const started = await call(machine, "machine.session.open", {agent: 'worker', input: 'Original delegation'})
  assert.equal(started.result.status, 'completed')
  const opened = machine.inspect((started.result.content as {session: string}).session)
  assert.deepEqual(opened.permissions, [], 'Replacing a supplier method cannot widen an accepted configured delegation')
  assert.deepEqual(communication.delegated(['worker']).configurations, before)
  configured.available = false
  const refused = await call(machine, "machine.session.open", {agent: 'worker', input: 'After withdrawal'})
  assert.equal(refused.result.status, 'failed', 'The captured method still observes its original owner')
  assert.match(JSON.stringify(refused.result.content), /Choose one permitted public agent or configured entry/)
})

test('workspace presentation requires the caller root original user message and permitted target', async t => {
  const {machine, communication} = await fixture()
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const work = await machine.start('worker', 'Original work', [], limits)
  const foreign = await machine.start('worker', 'Other user view', [], limits)
  await machine.send(foreign, {id: 'foreign-user', content: 'Open'})
  const invoke = async (trigger: string, message?: {id: string; content: Json; source?: {execution: string; thread: string; call: string}}) => {
    const id = await machine.start('driver', {tool: 'machine.session.present', args: {reference: work, trigger}}, [...communicationNames], limits)
    if (message) await machine.send(id, message)
    await eventually(async () => {await controls.get(machine)!.pump(); return !!machine.inspect(id).calls[0]?.outcome})
    return machine.inspect(id).calls[0]!
  }
  assert.equal((await invoke('missing')).outcome?.status, 'failed')
  assert.equal((await invoke('foreign-user')).outcome?.status, 'failed')
  const accepted = await invoke('own-user', {id: 'own-user', content: 'Open original work'})
  assert.equal(accepted.outcome?.status, 'completed')
  const publication = (await machine.read(accepted.id)).records[0]!.content as any
  assert.equal(publication.destination.id, work); assert.equal(publication.trigger.message, 'own-user')
  const injected = await invoke('peer-message', {id: 'peer-message', content: 'Open original work', source: {execution: foreign, thread: foreign, call: accepted.id}})
  assert.equal(injected.outcome?.status, 'failed')
})

test('separate consumers read permitted sessions, send media, retain provenance and correlate explicit replies', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', 'food diary', [], limits)
    const hidden = await machine.start('private', 'secret', [], limits)
    const read = await call(machine, "machine.thread.read", {thread: peer})
    assert.match(JSON.stringify(read.result.content), /food diary/)
    const refused = await call(machine, "machine.thread.read", {thread: hidden})
    assert.equal(refused.result.status, 'failed')
    assert.ok(!JSON.stringify(refused.result.content).includes('secret'))
    assert.equal((await call(machine, "machine.thread.send", {thread: hidden, content: 'bad'})).result.status, 'failed')
    const content = {parts: [{text: 'Analyze this'}, {mediaType: 'image/png', raw: 'aGVsbG8='}]}
    const sent = await call(machine, "machine.thread.send", {thread: peer, content, correlation: 'request-7'})
    assert.equal(sent.result.status, 'completed')
    const accepted = await machine.read(peer)
    assert.deepEqual(accepted.records[0]!.content, content)
    assert.deepEqual(accepted.records[0]!.source, {execution: sent.id, thread: sent.id, call: sent.call.id})
    assert.equal(accepted.records[0]!.correlation, 'request-7')
    await machine.run(peer)
    const outcome = await machine.outcome(machine.inspect(peer).outcome!)
    assert.match(JSON.stringify(outcome.content), /request-7/)
    const formatted = portMessage({id: '1', content, source: {execution: sent.id, thread: sent.id, call: sent.call.id}}) as {parts: Json[]}
    assert.deepEqual(formatted.parts.slice(1), content.parts)
    const observed = await call(machine, "machine.thread.read", {thread: peer})
    assert.equal(observed.result.status, 'completed')
  } finally { await communication.observations.close(); await machine.close() }
})

test('public work metadata is observable while its private context and commands require the original preparation grants', async t => {
  const clock = new TestClock(), granted = [...communicationNames]
  const secret: Binding = {id: 'secret', version: '1', tool: {definition: {name: 'secret', description: 'Private capability'},
    execute: async () => ({isError: false, content: 'private'})}}
  const load: CompositionLoader = (_read, _root, permissions, resources) => ({
    bindings: [...resources.filter(binding => permissions.includes(binding.id)), worker],
    exports: [{name: 'worker', target: worker.id, permissions}],
  })
  let communication: Communication
  const machine = await compose(new MemoryStore(), machine => {
    communication = new Communication(machine, clock, granted)
    return [driver, secret, ...communication.bindings]
  }, 1, {clock, load})
  t.after(async () => {await communication.observations.close(); await machine.close()})
  const memory = new Memory(), bytes = packageBundle(exportBundle(memory, memory.put({worker: true})),
    {name: 'test/worker', version: '1'}, {worker: {entry: 'worker', title: 'Worker', description: 'Controlled work'}})
  const broad = await machine.prepare(bytes, ['secret']), narrow = await machine.prepare(bytes, [])
  await machine.selectInstallation('broad', 0, broad)
  await machine.selectInstallation('narrow', 0, narrow)
  const hidden = await machine.invoke(broad, 'worker', 'private task', limits, undefined,
    {preparation: reference(broad), agent: 'worker', selection: 'broad'})
  const visible = await machine.invoke(narrow, 'worker', 'public task', limits)
  const invoke = async (tool: string, args: Json) => {
    const id = await machine.start('driver', {tool, args}, granted, limits)
    await machine.run(id)
    return machine.outcome(machine.inspect(id).calls[0]!.outcome!)
  }
  const listed = await invoke("machine.thread.read", {thread: visible})
  assert.equal(listed.status, 'completed')
  assert.match(JSON.stringify(listed.content), /public task/)
  const metadata = await invoke("machine.thread.read", {thread: hidden})
  assert.equal(metadata.status, 'completed', 'Granting another agent a tool must not make its public activity disappear')
  const described = metadata.content as {executionId: string; access: string; acceptsInput: boolean; recent: Json[]; request?: Json}
  assert.equal(described.executionId, hidden)
  assert.equal(described.access, 'metadata')
  assert.equal(described.acceptsInput, false)
  assert.deepEqual(described.recent, [])
  assert.equal(described.request, undefined)
  assert.doesNotMatch(JSON.stringify(metadata.content), /private task/)
  // The exact private request value is named, so only access can refuse it.
  const unknown = {$ref: machine.inspect(hidden).input!}
  for (const [tool, args, refusal] of [
    ["machine.thread.read", {thread: hidden, limit: 1}, /Messages require access/],
    ["machine.thread.read", {thread: hidden, record: {position: 0, read: {value: unknown}}}, /Messages require access/],
    ["machine.thread.send", {thread: hidden, content: 'injected'}, /outside the communication grant/],
    ["machine.thread.subscribe", {thread: hidden}, /outside the communication grant/],
  ] as const) {
    const refused = await invoke(tool, args)
    assert.equal(refused.status, 'failed', tool)
    assert.match(JSON.stringify(refused.content), refusal, tool)
  }
  assert.equal((await invoke("machine.thread.send", {thread: visible, content: 'permitted'})).status, 'completed')
  assert.equal((await machine.read(hidden)).records.length, 0)
  await machine.send(hidden, {id: 'owner-finish', content: 'finish'})
  await machine.run(hidden)
  const continued = await machine.sendThread(hidden, {id: 'owner-continue', content: 'continue'}, limits)
  assert.notEqual(continued.executionId, hidden)
  const continuedInspection = await invoke("machine.thread.read", {thread: hidden})
  assert.equal((continuedInspection.content as any).executionId, continued.executionId)
  assert.equal((continuedInspection.content as any).access, 'metadata', 'Continuation inherits the original preparation boundary')
  assert.doesNotMatch(JSON.stringify(continuedInspection.content), /private task/)
  assert.equal((await invoke("machine.thread.send", {thread: hidden, content: 'injected'})).status, 'failed')
  assert.equal((await invoke("machine.thread.read", {thread: hidden, limit: 1})).status, 'failed', 'Continuation does not weaken original history access')
})

test('opening a shared target refuses to choose a preparation by order; each public agent opens under its own selected grant', async t => {
  const clock = new TestClock(), grants = [...communicationNames, 'secret']
  const secret: Binding = {id: 'secret', version: '1', tool: {definition: {name: 'secret', description: 'Additional capability'},
    execute: async () => ({isError: false, content: null})}}
  const load: CompositionLoader = (_read, _root, permissions, resources) => ({
    bindings: [...resources.filter(binding => permissions.includes(binding.id)), worker],
    exports: [{name: 'worker', target: worker.id, permissions}],
  })
  const machine = await compose(new MemoryStore(), machine => [driver, secret, ...new Communication(machine, clock, grants).bindings], 1, {clock, load})
  t.after(() => machine.close())
  const memory = new Memory(), bytes = packageBundle(exportBundle(memory, memory.put({worker: true})),
    {name: 'test/shared-worker', version: '1'}, {worker: {entry: 'worker', title: 'Worker', description: 'Shared callable'}})
  const broad = await machine.prepare(bytes, ['secret']), narrow = await machine.prepare(bytes, [])
  await machine.selectInstallation('broad', 0, broad)
  await machine.selectInstallation('narrow', 0, narrow)
  const id = await machine.start('driver', {tool: "machine.session.open", args: {agent: worker.id, input: 'new work'}}, grants, limits)
  await machine.run(id)
  const outcome = await machine.outcome(machine.inspect(id).calls[0]!.outcome!)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome.content), /Choose one permitted public agent or configured entry/)
  assert.equal(machine.queries.list({target: worker.id}).items.length, 0)
  for (const [selection, preparation, permissions] of [['broad', broad, ['secret']], ['narrow', narrow, []]] as const) {
    const sender = await machine.start('driver', {tool: "machine.session.open", args: {agent: agentId(selection, 'worker'), input: selection}}, grants, limits)
    await machine.run(sender)
    const receipt = await machine.outcome(machine.inspect(sender).calls[0]!.outcome!)
    assert.equal(receipt.status, 'completed', JSON.stringify(receipt))
    const opened = machine.inspect((receipt.content as {session: string}).session)
    assert.equal(opened.target.id, worker.id)
    assert.deepEqual(opened.permissions, permissions)
    assert.deepEqual(opened.origin, {preparation: reference(preparation), agent: 'worker', selection})
  }
})

test('same accepted sender call recovers one receipt across recipient continuation', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', undefined, [], limits)
    const sent = await call(machine, "machine.thread.send", {thread: peer, content: 'one'})
    await machine.run(peer)
    const next = await machine.sendThread(peer, {id: 'owner-second', content: 'two'}, limits)
    const binding = communication.bindings.find(item => item.id === "machine.thread.send")!
    assert.ok('tool' in binding)
    const retry = await binding.tool.recover!({thread: peer, content: 'one'}, {id: sent.call.id, signal: new AbortController().signal})
    assert.deepEqual(retry?.content, sent.result.content)
    assert.equal((await machine.read(peer)).records.filter(item => item.direction === 'input').length, 1)
    assert.equal((await machine.read(next.executionId)).records.filter(item => item.direction === 'input').length, 1)
    await assert.rejects(machine.send(peer, {id: `message:${sent.call.id}`, content: 'one', source: {execution: 'forged', thread: sent.id, call: sent.call.id}}), /Conflicting/)
  } finally { await communication.observations.close(); await machine.close() }
})

test('completion subscriptions do not occupy the single call slot and survive reopen', async () => {
  const store = new MemoryStore()
  let system = await fixture(store)
  const peer = await system.machine.start('worker', 'first project', [], limits)
  const second = await system.machine.start('worker', 'second project', [], limits)
  const left = await call(system.machine, "machine.thread.subscribe", {thread: peer}, true)
  const right = await call(system.machine, "machine.thread.subscribe", {thread: second}, true)
  await system.machine.close()
  system = await fixture(new MemoryStore(await Array.fromAsync(store.read())))
  try {
    await system.communication.observations.open()
    await system.machine.send(second, {id: '2', content: 'finished second'})
    await system.machine.run(second)
    await eventually(async () => (await system.machine.read(right.id)).records.length === 1)
    assert.equal((await system.machine.read(left.id)).records.length, 0)
    await system.machine.send(peer, {id: '1', content: 'finished first'})
    await system.machine.run(peer)
    await eventually(async () => (await system.machine.read(left.id)).records.length === 1)
    // A worker that can continue stays observable; its one notice spends a
    // one-message subscription.
    const entries = await system.communication.observations.list()
    assert.ok(entries.every(item => item.status === 'exhausted'))
    assert.ok(entries.every(item => item.delivered === 1))
  } finally { await system.communication.observations.close(); await system.machine.close() }
})

test('notification admitted before a lost cursor acknowledgement is not redelivered after reopen', async () => {
  const store = new FaultStore()
  let system = await fixture(store)
  const peer = await system.machine.start('worker', undefined, [], limits)
  const subscriber = await call(system.machine, "machine.thread.subscribe", {thread: peer}, true)
  await system.machine.send(peer, {id: 'finish', content: 'done'})
  await system.machine.run(peer)
  // First commit is the input receipt, second is the subscriber cursor. Lose
  // the second acknowledgement independently of the component implementation.
  store.failAt = system.machine.revision + 1
  store.after = false
  await assert.rejects(system.communication.observations.open(), /Injected/)
  await system.communication.observations.close()
  await system.machine.close()
  store.failAt = Infinity
  system = await fixture(new MemoryStore(await Array.fromAsync(store.read())))
  try {
    await system.communication.observations.open()
    const records = (await system.machine.read(subscriber.id)).records
    assert.equal(records.length, 1)
    assert.equal((await system.communication.observations.list())[0]!.delivered, 1)
  } finally { await system.communication.observations.close(); await system.machine.close() }
})

test('full input queue retains a blocked cursor, then delivers once after capacity is released', async () => {
  const {machine, communication, clock} = await fixture()
  try {
    const peer = await machine.start('worker', undefined, [], limits)
    const subscriber = await call(machine, "machine.thread.subscribe", {thread: peer}, true)
    await machine.send(peer, {id: 'done', content: 'done'})
    await machine.run(peer)
    await machine.sendBatch(subscriber.id, Array.from({length: 8}, (_, i) => ({id: `fill-${i}`, content: i})))
    await communication.observations.open()
    assert.equal((await communication.observations.list())[0]!.status, 'blocked')
    await controls.get(machine)!.pump()
    await eventually(async () => (await communication.observations.list())[0]!.status === 'exhausted')
    assert.equal((await machine.read(subscriber.id)).records.length, 9)
    const pending = await machine.start('worker', undefined, [], limits)
    await call(machine, "machine.thread.subscribe", {thread: pending}, true)
    clock.time = limits.deadline
    // Reopen drives elapsed deadlines without extending them.
    await communication.observations.close()
    await communication.observations.open()
    assert.equal((await communication.observations.list()).find(item => item.request.execution === pending)!.status, 'expired')
  } finally { await communication.observations.close(); await machine.close() }
})

test('an explicitly closed receiver is never restarted by a late result', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', undefined, [], limits)
    const subscriber = await call(machine, "machine.thread.subscribe", {thread: peer}, true)
    await machine.closeThread(subscriber.id)
    await machine.send(peer, {id: 'done', content: 'late result'})
    await machine.run(peer)
    await communication.observations.open()
    assert.equal((await communication.observations.list())[0]!.status, 'cancelled')
    assert.equal(machine.queries.latest(subscriber.id), subscriber.id)
    assert.equal((await machine.read(subscriber.id)).records.length, 0)
  } finally { await communication.observations.close(); await machine.close() }
})

test('independent starts use the accepted identity and deadline when recovered', async () => {
  const {machine, communication, clock} = await fixture()
  try {
    const started = await call(machine, "machine.session.open", {agent: 'worker', input: 'kept'})
    assert.equal(started.result.status, 'completed')
    const binding = communication.bindings.find(item => item.id === "machine.session.open")!
    assert.ok('tool' in binding)
    clock.time = limits.deadline + 1
    const retry = await binding.tool.recover!({agent: 'worker', input: 'kept'}, {id: started.call.id, signal: new AbortController().signal})
    assert.deepEqual(retry?.content, started.result.content)
    const peers = machine.queries.list({target: 'worker'}).items
    assert.equal(peers.length, 1)
    assert.equal(peers[0]!.limits.deadline, limits.deadline)
  } finally { await communication.observations.close(); await machine.close() }
})

test('a second authorized consumer explicitly replies to the retained sender after its original call has finished', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('replier', undefined, ["machine.thread.send"], limits)
    const request = await call(machine, "machine.thread.send", {thread: peer, content: 'Question'})
    assert.equal(machine.inspect(request.id).outcome!.status, 'completed')
    assert.equal((await machine.run(peer)).status, 'completed')
    const latest = machine.queries.latest(request.id)
    assert.notEqual(latest, request.id)
    const reply = (await machine.read(latest)).records.find(record => record.direction === 'input')!
    assert.equal(reply.content, 'Explicit answer')
    assert.ok(reply.source && 'thread' in reply.source)
    assert.equal(reply.source!.thread, peer)
    assert.equal(reply.correlation, `message:${request.call.id}`)
  } finally { await communication.observations.close(); await machine.close() }
})

test('schema-selected observations advance over stream fragments without spending the wake allowance', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', 'filtered-output', [], limits)
    const subscriber = await call(machine, "machine.thread.subscribe", {thread: peer, output: true, messages: 2,
      filter: {type: 'object', properties: {type: {const: 'application.reply'}}, required: ['type']}}, true)
    await machine.send(peer, {id: 'finish', content: 'ready'})
    await machine.run(peer)
    await communication.observations.open()
    const records = (await machine.read(subscriber.id)).records
    assert.equal(records.length, 2)
    const result = (await communication.observations.list())[0]!
    assert.equal(result.status, 'exhausted')
    assert.equal(result.delivered, 2)
    assert.equal(result.cursor, 22)
    const notification = records[0]!.content as {type: string; thread: string; sequence: number; value: Json}
    assert.equal(notification.type, 'thread.output')
    assert.equal(notification.thread, peer)
    assert.equal(notification.sequence, 22)
    assert.deepEqual(notification.value, {type: 'application.reply', value: 7})
    // The skipped fragments stay in the thread's own History at their positions,
    // readable by a caller whose own grant covers the thread.
    const inspected = await call(machine, "machine.thread.read", {thread: peer, after: 1, limit: 1}, false, [...communicationNames, 'worker'])
    const fragment = (inspected.result.content as {records: {sequence: number; direction: string; content: {$ref: string}}[]}).records[0]!
    assert.equal(fragment.sequence, 2)
    assert.equal(fragment.direction, 'output')
    assert.equal(await machine.value(fragment.content.$ref), 'fragment')
  } finally { await communication.observations.close(); await machine.close() }
})

test('settled output freezes its exact selection before delivery and survives a lost cursor acknowledgment', async () => {
  const store = new FaultStore()
  let system = await fixture(store)
  const peer = await system.machine.start('worker', 'filtered-output', [], limits)
  const subscriber = await call(system.machine, "machine.thread.subscribe", {thread: peer, output: true, settled: true, messages: 1,
    filter: {type: 'object', properties: {type: {const: 'application.reply'}}, required: ['type']}}, true)
  await system.machine.send(peer, {id: 'finish', content: 'done'})
  await system.machine.run(peer)
  // Freeze selection, admit original input, then lose the cursor commit.
  store.failAt = system.machine.revision + 2
  store.after = false
  await assert.rejects(system.communication.observations.open(), /Injected/)
  await system.communication.observations.close(); await system.machine.close()
  store.failAt = Infinity
  system = await fixture(new MemoryStore(await Array.fromAsync(store.read())))
  try {
    await system.communication.observations.open()
    const records = (await system.machine.read(subscriber.id)).records
    assert.equal(records.length, 1)
    const notice = records[0]!.content as {sequence: number; value: Json}
    assert.equal(notice.sequence, 22)
    assert.deepEqual(notice.value, {type: 'application.reply', value: 7})
    const entry = (await system.communication.observations.list())[0]!
    assert.equal(entry.delivered, 1); assert.equal(entry.pending, undefined); assert.equal(entry.status, 'exhausted')
  } finally {await system.communication.observations.close(); await system.machine.close()}
})

test('reverse discovery cursors do not shift when another root is admitted', async () => {
  const {machine, communication} = await fixture()
  try {
    const first = await machine.start('worker', 'first', [], limits)
    const second = await machine.start('worker', 'second', [], limits)
    const page = machine.queries.list({roots: true, reverse: true, limit: 1})
    assert.equal(page.items[0]!.id, second)
    await machine.start('worker', 'newly admitted', [], limits)
    const next = machine.queries.list({roots: true, reverse: true, after: page.cursor, limit: 1})
    assert.equal(next.items[0]!.id, first)
    assert.equal(next.more, false)
  } finally { await communication.observations.close(); await machine.close() }
})

test('ten independent workers finish out of order after restart with one call slot and no crossed or duplicate notices', async () => {
  const store = new MemoryStore()
  let system = await fixture(store)
  const peers: string[] = [], subscribers: string[] = []
  for (let i = 0; i < 10; i++) {
    peers.push(await system.machine.start('worker', {task: i, instruction: `Independent task ${i}`}, [], limits))
    subscribers.push((await call(system.machine, "machine.thread.subscribe", {thread: peers[i]!}, i % 2 === 0)).id)
  }
  const identity = system.machine.id
  await system.communication.observations.close()
  await system.machine.close()
  system = await fixture(new MemoryStore(await Array.fromAsync(store.read())))
  try {
    assert.equal(system.machine.id, identity)
    await system.communication.observations.open()
    const order = [8, 2, 9, 0, 6, 3, 7, 1, 5, 4]
    const finished = new Set<number>()
    for (const i of order) {
      const message = {id: `finish-${i}`, content: {task: i, result: `Result ${i}`}}
      const accepted = await system.machine.send(peers[i]!, message)
      assert.equal(await system.machine.send(peers[i]!, message), accepted)
      await system.machine.run(peers[i]!)
      finished.add(i)
      await eventually(async () => (await system.machine.read(system.machine.queries.latest(subscribers[i]!))).records.length === 1)
      for (let j = 0; j < 10; j++) {
        const records = (await system.machine.read(system.machine.queries.latest(subscribers[j]!))).records
        assert.equal(records.length, finished.has(j) ? 1 : 0, `Only subscriber ${j} receives worker ${j}`)
        if (records.length) {
          const notice = records[0]!.content as {type: string; thread: string; execution: string; status: string; value: Json}
          assert.equal(notice.type, 'thread.completed')
          assert.equal(notice.thread, peers[j])
          assert.equal(notice.execution, peers[j])
          const outcome = await system.machine.outcome(system.machine.inspect(peers[j]!).outcome!)
          assert.equal(notice.status, outcome.status)
          assert.deepEqual(notice.value, outcome.content)
        }
      }
    }
    const entries = await system.communication.observations.list()
    assert.equal(entries.length, 10)
    for (let i = 0; i < 10; i++) assert.equal(system.machine.queries.latest(subscribers[i]!) === subscribers[i], i % 2 === 0, 'A late result resumes only a finished receiver')
    assert.ok(entries.every(entry => entry.status === 'exhausted' && entry.delivered === 1))
    assert.ok(system.machine.executions.flatMap(view => view.calls).every(call => call.outcome?.status === 'completed'))
    assert.equal(system.machine.unresolvedCalls.length, 0)
    for (const peer of peers) assert.deepEqual(system.machine.inspect(peer).limits, limits)
  } finally { await system.communication.observations.close(); await system.machine.close() }
})

test('a thread read retains the original task identity across a finished thread continuation', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', 'Create Cedar, a calorie diary', [], limits)
    await machine.send(peer, {id: 'done', content: 'first result'})
    await machine.run(peer)
    const successor = await machine.sendThread(peer, {id: 'revision', content: 'Make the chart blue'}, limits)
    const observation = await call(machine, "machine.thread.read", {thread: peer})
    const content = observation.result.content as {thread: string; executionId: string; request: {preview: string}}
    assert.equal(content.thread, peer)
    assert.equal(content.executionId, successor.executionId)
    assert.match(content.request.preview, /Cedar/, 'A read identifies the retained work, not just the latest follow-up')
    const continuation = await call(machine, "machine.thread.read", {thread: successor.executionId})
    assert.equal(continuation.result.status, 'failed', 'A continuation execution is not another thread')
  } finally { await communication.observations.close(); await machine.close() }
})

test('a thread read identifies a conversation opened without arguments by its first accepted user input', async () => {
  const {machine, communication} = await fixture()
  try {
    const peer = await machine.start('worker', undefined, [], limits)
    await machine.send(peer, {id: 'user-goal', content: 'Create Cedar, a calorie diary'})
    await machine.run(peer)
    const observed = await call(machine, "machine.thread.read", {thread: peer})
    const content = observed.result.content as {request?: {preview: string}}
    assert.match(content.request?.preview ?? '', /Cedar/)
  } finally { await communication.observations.close(); await machine.close() }
})

test('thread reads address threads, never the call executions inside them', async () => {
  const {machine, communication} = await fixture()
  try {
    const parent = await machine.start('driver', {tool: 'worker', args: 'Child request'}, ['worker'], limits)
    await eventually(async () => {
      await controls.get(machine)!.pump()
      return !!machine.inspect(parent).calls[0]?.childId
    })
    const child = machine.inspect(parent).calls[0]!.childId!
    const refused = await call(machine, "machine.thread.read", {thread: child})
    assert.equal(refused.result.status, 'failed')
    assert.match(JSON.stringify(refused.result.content), /Supply an exact thread or session ID/)
    const observed = await call(machine, "machine.thread.read", {thread: parent})
    const content = observed.result.content as {thread: string; request: {preview: string}}
    assert.equal(content.thread, parent)
    assert.match(content.request.preview, /Child request/)
  } finally { await communication.observations.close(); await machine.close() }
})
