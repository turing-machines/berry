import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Agents} from '../machine/agents.ts'
import {Schedules, type ScheduleConfiguration} from '../machine/schedules.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import {TestClock} from './helpers.ts'
import {setTimeout as delay} from 'node:timers/promises'

const limits = {calls: 16, steps: 64, concurrency: 1, timeout: 5000}

// This public agent is a separate Step implementation. Background identity and
// permission admission cannot depend on native syntax or conversation metadata.
async function fixture(t: TestContext, resident = false) {
  const clock = new TestClock()
  let store = new MemoryStore()
  const load: CompositionLoader = (read, root, permissions, resources) => {
    const label = (read(root) as {label: string}).label, target = root + '/work'
    return {bindings: [...resources.filter(item => permissions.includes(item.id)), {
      id: target, version: root, definition: {name: 'work', description: 'Return a retained label and input.', input: {type: 'integer'}},
      ...(resident ? {port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}, resume: ({state}: {state: import('../machine/memory/value.ts').Json}) => state} : {}),
      step: ({input, state, messages}) => resident
        ? {state: Number(state ?? 0) + messages.length, consume: [], calls: [], consumeMessages: messages.map(item => item.id),
          updates: messages.map(item => ({kind: 'message' as const, content: {received: item.content, source: item.source ?? null}})), wait: true}
        : {state: null, consume: [], calls: [], result: {status: 'completed', content: `${label}:${input}`}},
    }], exports: [{name: 'work', target, permissions}]}
  }
  const open = () => compose(store, [{id: 'effect', version: '1', tool: {
    definition: {name: 'effect', description: 'Controlled permission dependency'}, execute: async () => ({isError: false, content: null}),
  }}], 1, {clock, load})
  let machine = await open(), schedules = new Schedules(machine, clock), agents = new Agents(machine, {limits}, clock)
  t.after(async () => {await schedules.close(); await machine.close()})
  const prepare = (label: string, permissions: readonly string[] = ['effect']) => {
    const memory = new Memory(), root = memory.put({label})
    return machine.prepare(packageBundle(exportBundle(memory, root), {name: 'test/background', version: '1'}, {
      monitor: {title: 'Inventory monitor', description: 'Inspect a controlled inventory.', entry: 'work'},
    }), permissions)
  }
  const root = await prepare('original')
  await machine.selectInstallation('monitor', 0, root)
  const agent = agents.list()[0]!
  const configuration: ScheduleConfiguration = {name: 'Inventory check', root, entry: 'work', agent: agent.id, input: 1,
    start: 1000, interval: 1000, missed: 'latest', limits}
  return {clock, configuration, prepare, get machine() {return machine}, get schedules() {return schedules}, get agents() {return agents},
    reopen: async () => {
      await schedules.close(); await machine.close()
      store = new MemoryStore(await Array.fromAsync(store.read()))
      machine = await open(); schedules = new Schedules(machine, clock); agents = new Agents(machine, {limits}, clock)
    }}
}

test('the same finite public agent retains its identity for direct and scheduled work across restart', async t => {
  const f = await fixture(t)
  const direct = await f.agents.start(f.configuration.agent!, 1, 'direct')
  const expected = await f.machine.run(direct)
  await f.schedules.create(f.configuration, 'background', {kind: 'host', permissions: ['effect']})
  await f.reopen()
  await f.schedules.tick()
  const background = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  assert.deepEqual(await f.machine.run(background.id), expected)
  assert.equal(f.agents.instance(background.id).agentId, f.agents.instance(direct).agentId)
  assert.equal(f.agents.instance(background.id).title, 'Inventory monitor')
  assert.equal(f.agents.instance(background.id).conversation, false)
  assert.deepEqual(new Set((await f.agents.instances()).items.map(item => item.id)), new Set([direct, background.id]))
  const revision = f.machine.revision
  await assert.rejects(f.schedules.create({...f.configuration, agent: 'installation:invented'}, 'invalid', {kind: 'host', permissions: ['effect']}), /exact preparation/)
  assert.equal(f.machine.revision, revision)
})

const until = async (predicate: () => boolean) => {
  for (let turn = 0; turn < 200 && !predicate(); turn++) await delay(5)
  assert.ok(predicate(), 'The ordinary execution driver reached the expected state')
}

test('scheduled input uses the original instance, records timer provenance and keeps the live allowance', async t => {
  const f = await fixture(t, true)
  const instance = await f.agents.start(f.configuration.agent!, 1, 'resident')
  const running = f.machine.run(instance)
  await until(() => f.machine.inspect(instance).status === 'idle')
  const original = f.machine.inspect(instance).limits
  const created = await f.schedules.create({...f.configuration, instance, input: 'inspect', limits: {...limits, timeout: 1000}}, 'resident-timer', {kind: 'host', permissions: ['effect']}) as any
  await f.schedules.tick()
  await until(() => f.machine.inspect(instance).status === 'idle')
  const messages = (await f.machine.read(instance)).records
  const input = messages.find(item => item.direction === 'input')!
  assert.equal(input.content, 'inspect', 'Port input has its own contract, separate from opening arguments')
  assert.deepEqual(input.source, {schedule: created.id, at: 1000})
  assert.deepEqual(messages.find(item => item.direction === 'output')!.content, {received: 'inspect', source: input.source})
  assert.equal(f.machine.executions.length, 1)
  assert.deepEqual(f.machine.inspect(instance).limits, original)
  await f.machine.cancel(instance); await running
  f.clock.time = 2000
  await f.schedules.tick()
  const next = f.machine.queries.latest(instance)
  assert.notEqual(next, instance)
  assert.equal(f.machine.inspect(next).previousExecutionId, instance)
  assert.equal(f.machine.inspect(next).limits.deadline, 3000, 'A supported continuation uses the occurrence deadline')
  assert.equal(f.agents.instance(instance).executionId, next)
  assert.equal((await f.schedules.read() as any).items[0].runs, 2)
  await f.reopen()
  assert.equal(f.machine.queries.latest(instance), next)
  assert.deepEqual((await f.machine.read(next)).records[0]!.source, {schedule: created.id, at: 2000})
})

test('a human message winning the input-admission race makes a background occurrence skip without interruption', async t => {
  const f = await fixture(t, true)
  const instance = await f.agents.start(f.configuration.agent!, 1, 'busy')
  const running = f.machine.run(instance)
  await until(() => f.machine.inspect(instance).status === 'idle')
  // End the current execution at an ordinary resumable boundary for the test.
  await f.machine.cancel(instance); await running
  const admitted = f.machine.sendInstance.bind(f.machine)
  f.machine.sendInstance = async (...args) => {
    await admitted(instance, {id: 'human', content: 'Keep my turn'}, {...limits, deadline: 6000})
    return admitted(...args)
  }
  await f.schedules.create({...f.configuration, instance, input: 'background'}, 'busy-timer', {kind: 'host', permissions: ['effect']})
  await f.schedules.tick()
  const current = f.machine.inspect(f.machine.queries.latest(instance))
  assert.equal(current.outcome, null)
  assert.deepEqual((await f.machine.read(current.id)).records.map(item => item.content), ['Keep my turn'])
  const schedule = (await f.schedules.read() as any).items[0]
  assert.equal(schedule.status, 'active')
  assert.equal(schedule.skipped, 1)
  assert.equal(schedule.runs, 0)
  assert.equal(schedule.pending, undefined)
})

test('an accepted scheduled input survives a lost schedule settlement and pause without a second delivery', async t => {
  const f = await fixture(t, true)
  const instance = await f.agents.start(f.configuration.agent!, 1, 'receipt')
  const running = f.machine.run(instance)
  await until(() => f.machine.inspect(instance).status === 'idle')
  const created = await f.schedules.create({...f.configuration, instance, input: 'one'}, 'receipt-timer', {kind: 'host', permissions: ['effect']}) as any
  await f.schedules.tick()
  await until(() => f.machine.inspect(instance).status === 'idle')
  await f.machine.cancel(instance); await running
  const saved = await f.machine.state!.get('machine.schedules', 'entries')
  await f.machine.state!.set('machine.schedules', 'entries', saved.version, [{...created, next: 2000, pending: 1000}])
  await f.reopen()
  const result = await f.schedules.pause(created.id) as any
  assert.equal(result.runs, 1)
  assert.equal(result.skipped, 0)
  assert.equal(result.executionId, instance)
  assert.equal(f.machine.executions.length, 1)
  assert.equal((await f.machine.read(instance)).records.filter(item => item.direction === 'input').length, 1)
})

test('new instance input refuses changed installed-agent grants instead of restoring its historical authority', async t => {
  const f = await fixture(t, true)
  const instance = await f.agents.start(f.configuration.agent!, 1, 'restricted')
  const running = f.machine.run(instance)
  await until(() => f.machine.inspect(instance).status === 'idle')
  await f.schedules.create({...f.configuration, instance, input: 'inspect'}, 'restricted-timer', {kind: 'host', permissions: ['effect']})
  const restricted = await f.prepare('original', [])
  await f.machine.selectInstallation('monitor', f.machine.selections[0]!.version, restricted)
  await f.schedules.tick()
  assert.equal((await f.machine.read(instance)).records.length, 0)
  assert.equal((await f.schedules.read() as any).items[0].status, 'failed')
  assert.match((await f.schedules.read() as any).items[0].reason, /Agent access is pending/)
  await f.machine.cancel(instance); await running
})

test('source selection changes never retarget existing schedule intent or relabel its accepted agent', async t => {
  const f = await fixture(t)
  await f.schedules.create(f.configuration, 'pinned', {kind: 'host', permissions: ['effect']})
  const replacement = await f.prepare('replacement')
  await f.machine.selectInstallation('monitor', f.machine.selections[0]!.version, replacement)
  await f.reopen()
  await f.schedules.tick()
  const background = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  assert.deepEqual(await f.machine.run(background.id), {status: 'completed', content: 'original:1'})
  const direct = await f.agents.start(f.configuration.agent!, 1, 'new-direct')
  assert.deepEqual(await f.machine.run(direct), {status: 'completed', content: 'replacement:1'})
  assert.equal(f.agents.instance(background.id).agentId, f.agents.instance(direct).agentId)
  assert.notEqual(f.machine.inspect(background.id).target.id, f.machine.inspect(direct).target.id)
})

test('current installed-agent grants stop future openings while original occurrence receipts remain recoverable', async t => {
  const f = await fixture(t)
  const created = await f.schedules.create(f.configuration, 'grant-change', {kind: 'host', permissions: ['effect']}) as any
  await f.schedules.tick()
  const original = f.machine.executions[0]!
  await f.machine.run(original.id)
  const restricted = await f.prepare('original', [])
  await f.machine.selectInstallation('monitor', f.machine.selections[0]!.version, restricted)
  const saved = await f.machine.state!.get('machine.schedules', 'entries')
  await f.machine.state!.set('machine.schedules', 'entries', saved.version, [{...created, next: 2000, pending: 1000}])
  await f.reopen()
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 1, 'The accepted receipt settles before current grant checks')
  f.clock.time = 2000
  await f.schedules.tick()
  const observed = (await f.schedules.read() as any).items[0]
  assert.equal(observed.status, 'failed')
  assert.match(observed.reason, /Agent access no longer permits: effect/)
  assert.equal(f.machine.executions.length, 1)
  assert.equal(f.machine.inspect(original.id).outcome?.status, 'completed')
  await assert.rejects(f.machine.invoke(f.configuration.root, 'work', 1, {...limits, deadline: 7000}, 'stale-direct', original.origin), /Agent access no longer permits/)
  assert.equal(await f.machine.invoke(f.configuration.root, 'work', 1, original.limits, original.requestId, original.origin), original.id,
    'The ordinary start path also resolves its receipt before changed grants')
})

test('removing a selected agent blocks future timer admissions without deleting accepted instances', async t => {
  const f = await fixture(t)
  await f.schedules.create(f.configuration, 'removed', {kind: 'host', permissions: ['effect']})
  await f.schedules.tick()
  await f.machine.run(f.machine.executions[0]!.id)
  await f.machine.selectInstallation('monitor', f.machine.selections[0]!.version, null)
  f.clock.time = 2000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 1)
  assert.match((await f.schedules.read() as any).items[0].reason, /Selected agent preparation is unavailable/)
  assert.equal(f.agents.instance(f.machine.executions[0]!.id).title, 'Inventory monitor')
})
