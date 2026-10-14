import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose, restoreMachine} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {packageBundle} from '../machine/package.ts'
import {Agents, agentId} from '../machine/agents.ts'
import {targetOf} from '../machine/control/step.ts'
import {address} from '../machine/memory/value.ts'

async function fixture(t: TestContext, active = false, closeFailure?: RegExp, conversation = false) {
  const code = new JavaScript(), native = compositionLoader(new ModelCatalog([]), [], code)
  const store = new MemoryStore(), seed = await compose(store, [], 2, {load: native})
  const source = (name: string, result: number) => packageBundle(buildComposition([{path: name + '.md',
    content: `---\nname: ${name}\ndescription: Independent readiness witness\nlanguage: javascript\n${conversation ? 'conversation: true\nport: {input: true, output: true, limits: {messages: 32, bytes: 4096, pending: 8}}\n' : ''}---\nexport default () => ${result}`}], name),
    {name: 'test/' + name, version: '1'}, {[name]: {title: name, description: 'Independent readiness witness', entry: name}})
  const slow = await seed.prepare(source('slow', 7), []), fast = await seed.prepare(source('fast', 42), [])
  await seed.selectInstallation('slow', 0, slow)
  await seed.selectInstallation('fast', 0, fast)
  const slowContent = seed.installations.find(item => item.root === slow)!.installation.composition.$ref
  const retainedLimits = {calls: 4, steps: 16, concurrency: 2, deadline: Date.now() + 30000}
  const seedAgents = new Agents(seed, {limits: {calls: 4, steps: 16, concurrency: 2, timeout: 30000}}, new SystemClock())
  const original = active ? {slow: await seedAgents.start(agentId('slow', 'slow'), undefined, 'original-slow'),
    fast: await seedAgents.start(agentId('fast', 'fast'), undefined, 'original-fast')} : undefined
  const receipt = conversation && original ? await seedAgents.sendInput(original.slow,
    {id: 'accepted-before-restart', content: 'Original accepted input'}, retainedLimits) : undefined
  if (conversation && original) {await seed.cancel(original.slow); await seed.cancel(original.fast)}
  await seed.state!.set('fixture', 'marker', 0, 'Original retained setup')
  const records = await Array.fromAsync(store.read())
  await seed.close()
  const restored = await restoreMachine(new MemoryStore(records), 2), machine = restored.machine
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let aborted = false, loaded = false
  const load: CompositionLoader = async (...args) => {
    if (args[1] === slowContent) {
      entered.resolve()
      const signal = args[7]!
      const cancellation = Promise.withResolvers<never>()
      const abort = () => {aborted = true; cancellation.reject(signal.reason)}
      signal.throwIfAborted(); signal.addEventListener('abort', abort, {once: true})
      try {await Promise.race([release.promise, cancellation.promise])}
      finally {signal.removeEventListener('abort', abort)}
    }
    return native(...args)
  }
  load.describe = native.describe
  const opening = restored.bind([], load)
  void opening.then(() => {loaded = true}, () => {})
  t.after(async () => {
    release.resolve(); await opening.catch(() => {})
    try {
      if (closeFailure) await assert.rejects(machine.close(), closeFailure)
      else await machine.close()
    } finally {await code.close()}
  })
  await entered.promise
  const available = Promise.withResolvers<void>()
  const observe = () => {if (machine.installations.find(item => item.root === fast)?.available) available.resolve()}
  const unwatch = machine.watch(observe)
  observe()
  try {await available.promise} finally {unwatch()}
  const limits = {calls: 4, steps: 16, concurrency: 2, deadline: Date.now() + 10000}
  return {machine, opening, slow, fast, limits, original, receipt, release: () => release.resolve(),
    aborted: () => aborted, loaded: () => loaded}
}

test('a slow preparation holds neither the History writer nor an independent accepted preparation', {timeout: 15000}, async t => {
  const f = await fixture(t)
  assert.equal(f.loaded(), false)
  assert.equal(f.machine.installations.find(item => item.root === f.slow)!.preparing, true)
  assert.equal(f.machine.installations.find(item => item.root === f.fast)!.preparing, undefined)
  await f.machine.state!.set('fixture', 'during-loading', 0, 'Unrelated accepted write', AbortSignal.timeout(1000))
  const id = await f.machine.invoke(f.fast, 'fast', undefined, f.limits)
  assert.deepEqual(await f.machine.run(id), {status: 'completed', content: 42})
  assert.equal(f.loaded(), false, 'An unrelated invocation cannot release the blocked preparation')
  f.release(); await f.opening
  assert.equal(f.machine.installations.every(item => item.available), true)
  const slow = await f.machine.invoke(f.slow, 'slow', undefined, f.limits)
  assert.deepEqual(await f.machine.run(slow), {status: 'completed', content: 7})
})

test('a native preparation restores before an optional implementation and waits only when that exact Tool is called', {timeout: 15000}, async t => {
  const runtime = new JavaScript(), store = new MemoryStore(), catalog = new ModelCatalog([])
  let effects = 0, acquired = false
  const ready = {id: 'ready', version: 'original', tool: {definition: {name: 'ready', description: 'Independent ready capability'},
    execute: async () => ({isError: false, content: 'Ready result'})}}
  const delayed = {id: 'delayed', version: 'original', tool: {definition: {name: 'delayed', description: 'Exact delayed capability'},
    execute: async () => {assert.equal(acquired, true); effects++; return {isError: false, content: 'Original delayed result'}}}}
  const native = compositionLoader(catalog, ['ready', 'delayed'], runtime)
  const seed = await compose(store, [ready, delayed], 2, {load: native})
  const bytes = buildComposition([{path: 'agent.md', content: '---\nname: agent\ndescription: Use only the requested capability\nlanguage: javascript\ntools: [ready, delayed]\n---\nexport default (input, tools) => input ? tools.delayed() : tools.ready()\n'}], 'agent', [], ['ready', 'delayed'])
  const root = await seed.prepare(bytes, ['ready', 'delayed']), installation = seed.installations[0]!.installation
  const records = await Array.fromAsync(store.read())
  await seed.close()
  const restored = await restoreMachine(new MemoryStore(records), 2), machine = restored.machine
  const supplier = Promise.withResolvers<void>()
  let initialized = false
  const opening = restored.bind([ready], native, supplier.promise)
  void opening.then(() => {initialized = true}, () => {})
  t.after(async () => {supplier.resolve(); await opening.catch(() => {}); await machine.close(); await runtime.close()})
  await machine.readyPreparation(root, t.signal)
  assert.equal(initialized, false)
  assert.deepEqual(machine.installations[0]!.installation, installation)
  assert.equal(machine.installations[0]!.available, true)
  assert.equal(machine.installations[0]!.reason, undefined, 'An implementation still loading is not an unavailable resource')
  assert.equal(machine.hasTarget(targetOf(delayed)), false, 'No placeholder implementation is registered')
  const limits = {calls: 4, steps: 16, concurrency: 1, deadline: Date.now() + 10000}
  const independent = await machine.invoke(root, 'agent', false, limits)
  assert.deepEqual(await machine.run(independent), {status: 'completed', content: 'Ready result'})
  const pending = await machine.invoke(root, 'agent', true, limits)
  const planned = Promise.withResolvers<void>()
  const unwatch = machine.watch(() => {if (machine.inspect(pending).calls.length) planned.resolve()})
  const running = machine.run(pending, t.signal)
  try {await planned.promise} finally {unwatch()}
  const call = machine.inspect(pending).calls[0]!
  assert.deepEqual(call.target, targetOf(delayed)); assert.equal(call.dispatched, false); assert.equal(call.outcome, null)
  assert.equal(effects, 0)
  await machine.state!.set('fixture', 'while-tool-loading', 0, 'Independent accepted write', t.signal)
  acquired = true; machine.supply([delayed]); supplier.resolve()
  await opening
  assert.deepEqual(await running, {status: 'completed', content: 'Original delayed result'})
  assert.equal(effects, 1)
  assert.equal(machine.installations[0]!.reason, undefined, 'Availability is derived from the actual binding owner')
})

test('cancelling one pending invocation preserves its preparation and creates no execution', {timeout: 15000}, async t => {
  const f = await fixture(t), lifetime = new AbortController()
  const revision = f.machine.revision
  const invocation = f.machine.invoke(f.slow, 'slow', undefined, f.limits, 'pending', undefined, lifetime.signal)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.machine.executions.length, 0)
  lifetime.abort(new Error('Caller left'))
  await assert.rejects(invocation, /Caller left/)
  assert.equal(f.machine.revision, revision)
  assert.equal(f.aborted(), false, 'The caller does not own shared preparation loading')
  f.release(); await f.opening
  assert.equal(f.machine.installations.find(item => item.root === f.slow)!.available, true)
})

test('machine shutdown cancels and joins loading before final capture and rejects pending invocation', {timeout: 15000}, async t => {
  const f = await fixture(t)
  const invocation = f.machine.invoke(f.slow, 'slow', undefined, f.limits)
  const rejected = assert.rejects(invocation, /closing/)
  let captured = false
  await f.machine.close(async () => {
    assert.equal(f.aborted(), true)
    assert.equal(f.machine.available, false)
    assert.equal((await f.machine.state!.get('fixture', 'marker')).value, 'Original retained setup')
    captured = true
  })
  await rejected
  await assert.rejects(f.opening, /closing/)
  assert.equal(captured, true)
  assert.equal(f.machine.executions.length, 0)
})

test('a synchronous resource release failure still joins preparation cancellation before final capture', {timeout: 15000}, async t => {
  const f = await fixture(t, false, /Resource release refused/)
  let captured = false
  await assert.rejects(f.machine.close(async () => {
    assert.equal(f.aborted(), true)
    captured = true
  }, () => {throw new Error('Resource release refused')}), /Resource release refused/)
  await assert.rejects(f.opening, /closing/)
  assert.equal(captured, true)
})

test('removing a selected agent while its opening waits cannot invoke a later selection', {timeout: 15000}, async t => {
  const f = await fixture(t), agents = new Agents(f.machine, {
    limits: {calls: 4, steps: 16, concurrency: 2, timeout: 10000},
  }, new SystemClock())
  const starting = agents.start(agentId('slow', 'slow'), undefined, 'selected-before-wait')
  const refused = assert.rejects(starting, /selection changed/)
  await new Promise(resolve => setImmediate(resolve))
  const selected = f.machine.selections.find(item => item.id === 'slow')!
  await f.machine.selectInstallation(selected.id, selected.version, null)
  f.release(); await f.opening; await refused
  assert.equal(f.machine.executions.length, 0)
})

test('HTTP admits ready work and restores its active root while another exact preparation remains pending', {timeout: 15000}, async t => {
  let host: Host | undefined
  t.after(async () => {await host?.close()})
  const f = await fixture(t, true), token = 'readiness-http-original-token-00000000'
  host = new Host(f.machine, {token, limits: {calls: 4, steps: 16, concurrency: 2, timeout: 10000}},
    new SystemClock(), [], undefined, undefined, undefined, undefined, f.opening)
  const url = await host.listen()
  const request = async (path: string, body?: unknown) => {
    const response = await fetch(url + path, {headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      signal: AbortSignal.timeout(2000), ...(body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)})})
    assert.ok(response.ok, await response.clone().text())
    return response.json()
  }
  const info = await request('/machine')
  assert.equal(info.initializing, true)
  assert.equal(info.agents.find((item: {id: string}) => item.id === agentId('slow', 'slow')).preparing, true)
  assert.equal(info.agents.find((item: {id: string}) => item.id === agentId('fast', 'fast')).available, true)
  const receipt = await request('/executions', {root: f.fast, entry: 'fast', requestId: 'ready-http'})
  assert.deepEqual(await f.machine.run(receipt.executionId), {status: 'completed', content: 42})
  const publicReceipt = await request('/agents/' + encodeURIComponent(agentId('fast', 'fast')) + '/start', {requestId: 'public-ready'})
  assert.deepEqual(await f.machine.run(publicReceipt.executionId), {status: 'completed', content: 42})
  assert.deepEqual(await f.machine.run(f.original!.fast), {status: 'completed', content: 42})
  assert.equal(f.machine.inspect(f.original!.slow).outcome, null, 'A pending original Target cannot become a binding failure')
  assert.equal(f.loaded(), false)
  f.release(); await f.opening
  assert.deepEqual(await f.machine.run(f.original!.slow), {status: 'completed', content: 7})
})

test('HTTP input recovers original receipts and admits a ready chat without joining another preparation', {timeout: 15000}, async t => {
  const f = await fixture(t, true, undefined, true), token = 'readiness-input-original-token-0000000'
  const host = new Host(f.machine, {token, limits: {calls: 4, steps: 16, concurrency: 2, timeout: 10000}},
    new SystemClock(), [], undefined, undefined, undefined, undefined, f.opening)
  t.after(() => host.close())
  const url = await host.listen()
  const send = async (id: string, message: {id: string; content: string}, status = 200) => {
    const response = await fetch(url + '/executions/' + encodeURIComponent(id) + '/messages', {
      method: 'POST', headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body: JSON.stringify({messages: [message]}), signal: AbortSignal.timeout(2000),
    })
    assert.equal(response.status, status, await response.clone().text())
    return response.json()
  }
  const revision = f.machine.revision
  assert.deepEqual(await send(f.original!.slow, {id: 'accepted-before-restart', content: 'Original accepted input'}), f.receipt)
  assert.equal(f.machine.revision, revision, 'Lost acknowledgement recovery writes no new work or settings')
  await send(f.original!.slow, {id: 'accepted-before-restart', content: 'Changed bytes'}, 409)
  const accepted = await send(f.original!.fast, {id: 'independent', content: 'Ready chat input'})
  assert.notEqual(accepted.executionId, f.original!.fast)
  assert.equal((await f.machine.read(accepted.executionId)).records.filter(item => item.direction === 'input').length, 1)
  assert.equal(f.loaded(), false)
  const agents = new Agents(f.machine, {limits: {calls: 4, steps: 16, concurrency: 2, timeout: 10000}}, new SystemClock())
  assert.deepEqual(await agents.sendInput(f.original!.slow,
    {id: 'accepted-before-restart', content: 'Original accepted input'}, {...f.limits, deadline: 1}), f.receipt)
  await assert.rejects(agents.sendInput(f.original!.slow,
    {id: 'expired-before-acceptance', content: 'Not accepted'}, {...f.limits, deadline: 1}), /Deadline/)
  const cancelled = new AbortController()
  const waiting = agents.sendInput(f.original!.slow, {id: 'cancelled-before-acceptance', content: 'Not accepted'}, f.limits, cancelled.signal)
  const refused = assert.rejects(waiting, /Caller left/)
  await new Promise(resolve => setImmediate(resolve))
  cancelled.abort(new Error('Caller left')); await refused
  assert.equal(f.aborted(), false, 'A caller cannot cancel the shared preparation')
  assert.equal(f.machine.queries.inputReceipt(f.original!.slow, 'cancelled-before-acceptance'), null)
  await f.machine.state!.set('fixture', 'during-input-wait', 0, 'The History writer remains available', t.signal)
  const pending = agents.sendInput(f.original!.slow, {id: 'after-acquisition', content: 'Wait for this agent only'}, f.limits, t.signal)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.machine.queries.inputReceipt(f.original!.slow, 'after-acquisition'), null)
  f.release(); await f.opening
  const delivered = await pending
  assert.notEqual(delivered.executionId, f.original!.slow)
  assert.deepEqual(f.machine.queries.inputReceipt(f.original!.slow, 'after-acquisition'),
    {...delivered, content: address('Wait for this agent only')})
})

test('an input wait cannot lend authority from an agent removed during preparation', {timeout: 15000}, async t => {
  const f = await fixture(t, true, undefined, true)
  const agents = new Agents(f.machine, {limits: {calls: 4, steps: 16, concurrency: 2, timeout: 10000}}, new SystemClock())
  const input = {id: 'selection-removed-before-acceptance', content: 'Not accepted'}
  const sending = agents.sendInput(f.original!.slow, input, f.limits, t.signal)
  const refused = assert.rejects(sending, /Selected agent preparation is unavailable/)
  await new Promise(resolve => setImmediate(resolve))
  const selected = f.machine.selections.find(item => item.id === 'slow')!
  await f.machine.selectInstallation(selected.id, selected.version, null)
  f.release(); await f.opening; await refused
  assert.equal(f.machine.queries.inputReceipt(f.original!.slow, input.id), null)
  assert.equal(f.machine.queries.latest(f.original!.slow), f.original!.slow)
  assert.deepEqual(await agents.sendInput(f.original!.slow,
    {id: 'accepted-before-restart', content: 'Original accepted input'}, f.limits, t.signal), f.receipt,
    'An original receipt remains observable after selection removal')
})
