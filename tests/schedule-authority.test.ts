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

async function fixture(t: TestContext) {
  const clock = new TestClock(), code = new JavaScript()
  let store = new MemoryStore(), effects = 0, hosting!: Hosting
  const caller: Binding = {id: 'caller', version: '1', definition: {name: 'caller', description: 'Request one admitted operation'},
    step: ({input, calls, results}) => !calls.length
      ? {state: null, consume: [], calls: [input as {target: string; args: Json}]}
      : {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}}
  const open = () => compose(store, machine => {
    // The host deliberately has broader grants than a limited caller. They
    // cannot stand in for that caller's authority to schedule another agent.
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)], ['audit_effect', 'create_schedule', 'authorize_schedule'])
    return [caller, ...hosting.bindings, {id: 'audit_effect', version: '1', tool: {
      definition: {name: 'audit_effect', description: 'Count an observable effect'}, execute: async () => ({isError: false, content: ++effects}),
    }}]
  }, 2, {clock, load: compositionLoader(new ModelCatalog([]), ['audit_effect'], code)})
  let machine = await open()
  const close = async () => {await hosting.schedules.close(); await hosting.resource.close?.(); await machine.close()}
  t.after(async () => {await close(); await code.close()})
  const root = await machine.prepare(buildComposition([{path: 'work.md', content: '---\nname: work\ndescription: Perform an admitted effect\nlanguage: javascript\ntools: [audit_effect]\n---\nexport default (input, tools) => tools.audit_effect(input)'}], 'work', [], ['audit_effect']), ['audit_effect'])
  const configuration = {name: 'Authorized work', root, entry: 'work', start: 1000, interval: 1000, until: 10000, maxRuns: 2, missed: 'latest',
    limits: {calls: 2, steps: 8, concurrency: 1, timeout: 5000}}
  const call = async (target: string, args: Json, permissions: readonly string[]) => {
    const id = await machine.start('caller', {target, args}, permissions, {calls: 4, steps: 8, concurrency: 1, deadline: clock.now() + 10000})
    return {id, outcome: await machine.run(id)}
  }
  return {clock, root, configuration, call, get machine() {return machine}, get hosting() {return hosting}, get effects() {return effects},
    reopen: async () => {await close(); store = new MemoryStore(await Array.fromAsync(store.read())); machine = await open()},
  }
}

test('a schedule cannot acquire a recipient grant absent from its caller even when the host permits it', async t => {
  const f = await fixture(t)
  const direct = await f.call('audit_effect', {}, ['create_schedule'])
  assert.equal(direct.outcome.status, 'failed')
  const refused = await f.call('create_schedule', f.configuration, ['create_schedule'])
  assert.match(JSON.stringify(refused.outcome), /Recipient exceeds caller resource grants: audit_effect/)
  assert.deepEqual((await f.hosting.schedules.read() as {items: Json[]}).items, [])
  assert.equal(f.effects, 0)
  const accepted = await f.call('create_schedule', f.configuration, ['create_schedule', 'audit_effect'])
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

test('legacy authority gaps preserve accepted receipts and require explicit authorization for future occurrences', async t => {
  const f = await fixture(t)
  const accepted = await f.call('create_schedule', f.configuration, ['create_schedule', 'audit_effect'])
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
  const refused = await f.call('authorize_schedule', {id}, ['authorize_schedule'])
  assert.match(JSON.stringify(refused.outcome), /Recipient exceeds caller resource grants/)
  assert.deepEqual(await f.machine.state!.get('machine.schedules', 'entries'), before)
  const restored = await f.call('authorize_schedule', {id}, ['authorize_schedule', 'audit_effect'])
  assert.equal(restored.outcome.status, 'completed')
  await f.hosting.schedules.tick()
  const occurrences = f.machine.executions.filter(item => item.requestId?.startsWith('schedule:'))
  assert.equal(occurrences.length, 2)
  await f.machine.run(occurrences[1]!.id)
  assert.equal(f.effects, 2)
  assert.equal(f.machine.inspect(work.id).outcome?.status, 'completed')
})
