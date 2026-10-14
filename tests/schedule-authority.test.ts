import {HttpServiceDriver} from '../composition/http-service.ts'

import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Hosting} from '../composition/hosting.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {TestClock} from './helpers.ts'
import {RecipientAccess} from '../composition/recipient.ts'
import {InvocationAccess} from '../machine/invocation-authority.ts'
import type {Recipient} from '../machine/endpoint.ts'
import {readSchedules} from '../server/observations.ts'

test('schedule Tool recovery observes its durable command result after another user command', async t => {
  const f = await fixture(t)
  const permissions = ['audit_effect', 'machine.schedule.create', 'machine.schedule.resume']
  const created = await f.call('machine.schedule.create', {...f.configuration, start: 2000}, permissions)
  const item = created.outcome.content as {id: string}
  const createCall = f.machine.inspect(created.id).calls[0]!.id
  await f.hosting.schedules.pause(item.id)
  const resumed = await f.call('machine.schedule.resume', {id: item.id}, permissions)
  const resumeCall = f.machine.inspect(resumed.id).calls[0]!.id
  await f.hosting.schedules.pause(item.id)
  await f.reopen()
  const revision = f.machine.revision
  for (const [name, call, expected] of [
    ['machine.schedule.create', createCall, created.outcome.content],
    ['machine.schedule.resume', resumeCall, resumed.outcome.content],
  ] as const) {
    const binding = f.hosting.bindings.find(item => item.id === name)!
    assert.ok('tool' in binding && binding.tool.recover)
    assert.deepEqual(await binding.tool.recover({}, {id: call, signal: AbortSignal.timeout(1000)}), {isError: false, content: expected})
    assert.equal(await binding.tool.recover({}, {id: 'missing', signal: AbortSignal.timeout(1000)}), undefined)
  }
  assert.equal(f.machine.revision, revision)
  assert.equal(readSchedules(await f.hosting.schedules.read()).items[0]!.status, 'paused')
  assert.equal(f.effects, 0)
})

async function fixture(t: TestContext) {
  const clock = new TestClock(), code = new JavaScript()
  let store = new MemoryStore(), effects = 0, hosting!: Hosting
  const caller: Binding = {id: 'caller', version: '1', definition: {name: 'caller', description: 'Request one admitted operation'},
    step: ({input, calls, results}) => !calls.length
      ? {state: null, consume: [], calls: [input as {target: string; args: Json}]}
      : {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}}
  const narrow: Binding = {id: 'narrow', version: '1', definition: {name: 'narrow', description: 'Narrow authority before requesting work'},
    step: ({input}) => {
      const value = input as {request: Json; permissions: string[]}
      return {state: null, consume: [], calls: [], result: {status: 'completed', content: null},
        next: {target: 'caller', args: value.request, permissions: value.permissions}}
    }}
  const open = () => compose(store, machine => {
    // The host deliberately has broader grants than a limited caller. They
    // cannot stand in for that caller's authority to schedule another agent.
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)], ['audit_effect', "machine.schedule.create", "machine.schedule.authorize"])
    return [caller, narrow,
      {id: 'fixed-narrow', version: '1', definition: {name: 'narrow', description: 'Narrow before delegation'},
        step: ({input}) => ({state: null, consume: [], calls: [], result: {status: 'completed', content: null},
          next: {target: 'caller', args: input ?? null, permissions: ["machine.schedule.create", 'route', 'host_route']}})},
      {id: 'advance', version: '1', definition: {name: 'advance', description: 'Delegate before narrowing'},
        step: ({input, calls, results}) => !calls.length
          ? {state: null, consume: [], calls: [input as {target: string; args: Json}]}
          : {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome,
            next: {target: 'done', args: null, permissions: []}}},
      {id: 'done', version: '1', definition: {name: 'done', description: 'Complete without grants'},
        step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: null}})},
      ...(['route', 'host_route'] as const).map(id => ({id, version: '1', tool: {
        definition: {name: id, description: 'Check the exact recipient authority'},
        ...(id === 'host_route' ? {delegation: {permissions: ['audit_effect'], defaults: []}} : {}),
        execute: async (input: Json, context: {id: string}) => {
          await new RecipientAccess(machine, clock).authorize(input as Recipient, {kind: id === 'host_route' ? 'delegation' : 'call', call: context.id})
          return {isError: false, content: 'authorized'}
        },
      }})),
      ...hosting.bindings, {id: 'audit_effect', version: '1', tool: {
      definition: {name: 'audit_effect', description: 'Count an observable effect'}, execute: async () => ({isError: false, content: ++effects}),
    }}]
  }, 2, {clock, load: compositionLoader(new ModelCatalog([]), ['audit_effect', 'machine.schedule.next'], code)})
  let machine = await open()
  const close = async () => {await hosting.schedules.close(); await hosting.resource.close?.(); await machine.close()}
  t.after(async () => {await close(); await code.close()})
  const root = await machine.prepare(buildComposition([{path: 'work.md', content: '---\nname: work\ndescription: Perform an admitted effect\nlanguage: javascript\ntools: [audit_effect]\n---\nexport default (input, tools) => tools.audit_effect(input)'}], 'work', [], ['audit_effect']), ['audit_effect'])
  const configuration = {name: 'Authorized work', root, entry: 'work', start: 1000, interval: 1000, until: 10000, maxRuns: 2, missed: 'latest',
    limits: {calls: 2, steps: 8, concurrency: 1, timeout: 5000}}
  const call = async (target: string, args: Json, permissions: readonly string[], entry: string | string[] = 'caller') => {
    const narrowed = Array.isArray(entry) ? entry : undefined
    const id = await machine.start(narrowed ? 'narrow' : entry as string,
      narrowed ? {request: {target, args}, permissions: narrowed} : {target, args},
      narrowed ? [...permissions, 'caller'] : permissions, {calls: 4, steps: 8, concurrency: 1, deadline: clock.now() + 10000})
    return {id, outcome: await machine.run(id)}
  }
  return {clock, root, configuration, call, get machine() {return machine}, get hosting() {return hosting}, get effects() {return effects},
    reopen: async () => {await close(); store = new MemoryStore(await Array.fromAsync(store.read())); machine = await open()},
  }
}

test('transfer removes direct, scheduled and recipient delegation authority at the same admitted position', async t => {
  const f = await fixture(t)
  const permissions = ['caller', 'audit_effect', "machine.schedule.create", 'route', 'host_route']
  const direct = await f.call('audit_effect', {}, permissions, 'fixed-narrow')
  assert.equal(direct.outcome.status, 'failed')
  const recipient = {root: f.root, entry: 'work', limits: f.configuration.limits}
  const scheduled = await f.call("machine.schedule.create", f.configuration, permissions, 'fixed-narrow')
  await t.test('scheduled authority', () => {
    assert.match(JSON.stringify(scheduled.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  })
  await t.test('recipient authority', async () => {
    const routed = await f.call('route', recipient, permissions, 'fixed-narrow')
    assert.match(JSON.stringify(routed.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  })
  const host = await f.call('host_route', recipient, permissions, 'fixed-narrow')
  assert.equal(host.outcome.status, 'completed', 'Explicit host delegation remains a separate policy')
  await f.reopen()
  assert.deepEqual(await f.machine.outcome(f.machine.inspect(scheduled.id).outcome!), scheduled.outcome)
  await f.hosting.schedules.tick()
  assert.deepEqual((await f.hosting.schedules.read() as {items: Json[]}).items, [])
  assert.equal(f.effects, 0)
})

test('later transfer cannot revoke the frozen authority of an already admitted schedule', async t => {
  const f = await fixture(t)
  const accepted = await f.call("machine.schedule.create", f.configuration, ["machine.schedule.create", 'audit_effect', 'done'], 'advance')
  assert.equal(accepted.outcome.status, 'completed')
  assert.deepEqual(f.machine.inspect(accepted.id).position?.permissions, [])
  const call = f.machine.inspect(accepted.id).calls[0]!
  const authority = await new InvocationAccess(f.machine).authorize(f.root, 'work', {kind: 'call', call: call.id}, false)
  assert.deepEqual(authority.permissions, ['audit_effect'])
  await f.reopen()
  await new InvocationAccess(f.machine).verify(f.root, 'work', authority)
  await f.hosting.schedules.tick()
  const work = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  assert.equal((await f.machine.run(work.id)).status, 'completed')
  assert.equal(f.effects, 1)
})

test('a schedule cannot acquire a recipient grant absent from its caller even when the host permits it', async t => {
  const f = await fixture(t)
  const direct = await f.call('audit_effect', {}, ["machine.schedule.create"])
  assert.equal(direct.outcome.status, 'failed')
  const refused = await f.call("machine.schedule.create", f.configuration, ["machine.schedule.create"])
  assert.match(JSON.stringify(refused.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  assert.deepEqual((await f.hosting.schedules.read() as {items: Json[]}).items, [])
  assert.equal(f.effects, 0)
  const accepted = await f.call("machine.schedule.create", f.configuration, ["machine.schedule.create", 'audit_effect'])
  assert.equal(accepted.outcome.status, 'completed')
  const record = accepted.outcome.content as {authority: {source: {kind: string; call: string}; permissions: string[]}}
  assert.equal(record.authority.source.kind, 'call')
  assert.equal(record.authority.source.call, f.machine.inspect(accepted.id).calls[0]!.id)
  assert.deepEqual(record.authority.permissions, ['audit_effect'])
  await f.reopen()
  await f.hosting.schedules.tick()
  const work = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  assert.equal((await f.machine.run(work.id)).status, 'completed')
  assert.equal(f.effects, 1)
})

test('transfer narrowing applies equally to direct work and scheduled delegation across restart', async t => {
  const f = await fixture(t)
  const permissions = ['audit_effect', "machine.schedule.create"]
  assert.equal((await f.call('audit_effect', {}, permissions, ["machine.schedule.create"])).outcome.status, 'failed')
  const refused = await f.call("machine.schedule.create", f.configuration, permissions, ["machine.schedule.create"])
  assert.match(JSON.stringify(refused.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  const original = await f.machine.details(refused.id)
  assert.ok(original.permissions.includes('audit_effect'))
  assert.deepEqual(original.position?.permissions, ["machine.schedule.create"])
  await f.reopen()
  await f.hosting.schedules.tick()
  assert.equal(f.effects, 0)
  assert.deepEqual((await f.hosting.schedules.read() as {items: Json[]}).items, [])
  assert.deepEqual(await f.machine.outcome(f.machine.inspect(refused.id).outcome!), original.outcome)
})

test('legacy authority gaps preserve accepted receipts and require explicit authorization for future occurrences', async t => {
  const f = await fixture(t)
  const accepted = await f.call("machine.schedule.create", f.configuration, ["machine.schedule.create", 'audit_effect'])
  const id = (accepted.outcome.content as {id: string}).id
  await f.hosting.schedules.tick()
  const work = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  await f.machine.run(work.id)
  const saved = await f.machine.state!.get('machine.schedules', 'entries')
  const {authority: _, ...old} = (saved.value as Record<string, Json>[])[0]!
  await f.machine.state!.set('machine.schedules', 'entries', saved.version, [{...old, pending: 1000, runs: 0}])
  await f.reopen()
  await f.hosting.schedules.tick()
  assert.equal(f.machine.executions.filter(item => item.requestId?.startsWith('schedule:')).length, 1)
  assert.equal(f.effects, 1)
  f.clock.time = 2000
  await f.hosting.schedules.tick()
  const stopped = (await f.hosting.schedules.read() as {items: {status: string; reason: string}[]}).items[0]!
  assert.equal(stopped.status, 'failed')
  assert.match(stopped.reason, /no retained invocation authority/)
  const before = await f.machine.state!.get('machine.schedules', 'entries')
  const refused = await f.call("machine.schedule.authorize", {id}, ["machine.schedule.authorize"])
  assert.match(JSON.stringify(refused.outcome), /Recipient exceeds caller resource grants/)
  assert.deepEqual(await f.machine.state!.get('machine.schedules', 'entries'), before)
  const restored = await f.call("machine.schedule.authorize", {id}, ["machine.schedule.authorize", 'audit_effect'])
  assert.equal(restored.outcome.status, 'completed')
  await f.hosting.schedules.tick()
  const occurrences = f.machine.executions.filter(item => item.requestId?.startsWith('schedule:'))
  assert.equal(occurrences.length, 2)
  await f.machine.run(occurrences[1]!.id)
  assert.equal(f.effects, 2)
  assert.equal(f.machine.inspect(work.id).outcome?.status, 'completed')
})

test('resume and update require the actual caller grants, including after a transfer or host restart', async t => {
  const f = await fixture(t)
  const accepted = await f.call('machine.schedule.create', f.configuration, ['machine.schedule.create', 'audit_effect'])
  const id = (accepted.outcome.content as {id: string}).id
  await f.hosting.schedules.pause(id)
  await f.reopen()
  const paused = await f.machine.state!.get('machine.schedules', 'entries')
  const resume = await f.call('machine.schedule.resume', {id}, ['machine.schedule.resume', 'audit_effect'], ['machine.schedule.resume'])
  assert.match(JSON.stringify(resume.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  assert.deepEqual(await f.machine.state!.get('machine.schedules', 'entries'), paused)
  const item = (await f.hosting.schedules.read() as {items: {version: string}[]}).items[0]!
  const configuration = {...f.configuration, start: 2000}
  const update = await f.call('machine.schedule.update', {id, version: item.version, configuration}, ['machine.schedule.update'])
  assert.match(JSON.stringify(update.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  assert.deepEqual(await f.machine.state!.get('machine.schedules', 'entries'), paused)
  assert.equal(f.effects, 0)
  const changed = await f.call('machine.schedule.update', {id, version: item.version, configuration}, ['machine.schedule.update', 'audit_effect'])
  assert.equal(changed.outcome.status, 'completed')
  assert.equal((changed.outcome.content as {status: string}).status, 'paused')
  assert.equal((await f.call('machine.schedule.resume', {id}, ['machine.schedule.resume', 'audit_effect'])).outcome.status, 'completed')
  f.clock.time = 2000
  await f.hosting.schedules.tick()
  const work = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  await f.machine.run(work.id)
  assert.equal(f.effects, 1)
})

test('an authored agent chooses its own next wake without administrative update permission or growing its bounds', async t => {
  const f = await fixture(t)
  const root = await f.machine.prepare(buildComposition([{path: 'wake.md', content: `---
name: wake
description: Choose the next check using the owned schedule.
language: javascript
tools: [machine.schedule.next]
---
export default async (input, tools) => {
  const schedule = await tools['machine.schedule.next']({});
  return tools['machine.schedule.next']({id: schedule.id, version: schedule.version, start: input});
}`}], 'wake', [], ['machine.schedule.next']), ['machine.schedule.next'])
  const configuration = {name: 'Self-directed check', root, entry: 'wake', input: 3000, start: 1000, until: 10000, maxRuns: 2, missed: 'latest' as const,
    limits: {calls: 4, steps: 12, concurrency: 1, timeout: 5000}}
  const created = await f.hosting.schedules.create(configuration, 'choose-wake', {kind: 'host', permissions: ['machine.schedule.next']}) as any
  await f.hosting.schedules.tick()
  const work = f.machine.executions.find(item => item.requestId?.startsWith('schedule:'))!
  assert.equal((await f.machine.run(work.id)).status, 'completed')
  const updated = (await f.hosting.schedules.read() as any).items[0]
  assert.deepEqual(updated.configuration, {...created.configuration, start: 3000})
  assert.equal(updated.runs, 1)
  assert.equal(updated.next, 3000)
  assert.equal(updated.status, 'active')
  assert.equal(work.permissions.includes('machine.schedule.update'), false)
  const intruder = await f.call('machine.schedule.next', {id: created.id, version: updated.version, start: 4000}, ['machine.schedule.next'])
  assert.match(JSON.stringify(intruder.outcome), /owned by this calling instance/)
  assert.deepEqual((await f.hosting.schedules.read() as any).items[0], updated)
  await f.reopen()
  f.clock.time = 3000
  await f.hosting.schedules.tick()
  const next = f.machine.executions.filter(item => item.requestId?.startsWith('schedule:')).at(-1)!
  await f.hosting.schedules.pause(created.id)
  const paused = (await f.hosting.schedules.read() as any).items[0]
  assert.equal(paused.status, 'paused')
  assert.equal((await f.machine.run(next.id)).status, 'failed', 'The agent cannot undo an explicit pause of consumed one-shot intent')
  assert.deepEqual((await f.hosting.schedules.read() as any).items[0], paused)
})

test('authenticated schedule commands share the core receipts, versions and explicit host grant ceiling', async t => {
  const f = await fixture(t), channel = f.hosting.scheduleResource, signal = new AbortController().signal
  const configuration = {...f.configuration, start: 2000}
  const created = await channel.send!({action: 'create', requestId: 'ui-create', configuration}, signal) as {id: string}
  const first = readSchedules(await channel.read(signal)).items[0]!
  assert.equal(first.id, created.id)
  assert.equal(first.next, 2000)
  assert.equal(first.skipped, 0)
  const revision = f.machine.revision
  await channel.send!({action: 'create', requestId: 'ui-create', configuration}, signal)
  assert.equal(f.machine.revision, revision)
  await assert.rejects(channel.send!({id: created.id}, signal), /Choose a schedule action/)
  await channel.send!({action: 'pause', id: created.id}, signal)
  const paused = readSchedules(await channel.read(signal)).items[0]!
  await channel.send!({action: 'update', requestId: 'ui-update', id: created.id, version: paused.version, configuration: {...configuration, start: 3000}}, signal)
  assert.equal(readSchedules(await channel.read(signal)).items[0]!.status, 'paused')
  await channel.send!({action: 'resume', id: created.id}, signal)
  f.clock.time = 3000
  await f.hosting.schedules.tick()
  assert.equal(readSchedules(await channel.read(signal)).items[0]!.runs, 1)
  const denied = new Hosting(f.machine, f.clock, [], [])
  try {
    const before = await f.machine.state!.get('machine.schedules', 'entries')
    await assert.rejects(denied.scheduleResource.send!({action: 'create', requestId: 'ungranted-host', configuration}, signal), /Recipient exceeds caller resource grants/)
    assert.deepEqual(await f.machine.state!.get('machine.schedules', 'entries'), before)
  } finally {await denied.close()}
})
