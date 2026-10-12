import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UIOutbox, type UIStorage, type UIScope } from '../clients/app/src/ui-outbox.ts'
import { presentationFixture } from './fixtures/presentation.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Json } from '../machine/memory/value.ts'

class Storage implements UIStorage {
  readonly values = new Map<string, string>()
  fault: 'before' | 'after' | undefined
  async change(key: string, update: (saved: string | null) => string): Promise<string> {
    const next = update(this.values.get(key) ?? null)
    if (this.fault === 'before') throw new Error('Storage unavailable')
    this.values.set(key, next)
    if (this.fault === 'after') throw new Error('Storage acknowledgement lost')
    return next
  }
}
const scope: UIScope = {machineId: 'machine', generation: 0, source: {surface: `surface:${'a'.repeat(64)}`, revision: 1}}
const receipt = {interactionId: 'ui:one', executionId: 'execution:one'}

test('client retention precedes dispatch, and failed storage acknowledgements never send work', async () => {
  for (const fault of ['before', 'after'] as const) {
    const storage = new Storage(); storage.fault = fault
    let calls = 0
    const box = new UIOutbox(storage, scope, async () => {calls++; return receipt})
    await assert.rejects(box.submit('machine.instance.send', 'original', 'one'), /Storage/)
    assert.equal(calls, 0)
    storage.fault = undefined
    const reopened = new UIOutbox(storage, scope, async command => {
      assert.equal((command as {action: string}).action, 'machine.instance.send')
      calls++; return receipt
    })
    assert.equal((await reopened.list()).length, fault === 'before' ? 0 : 1)
    assert.equal(calls, 0, 'Reading retained requests is inert')
    if (fault === 'after') { assert.deepEqual(await reopened.retry('one'), receipt); assert.equal(calls, 1) }
  }
})

test('lost delivery and client/host restart recover the exact old action even after retirement', async t => {
  const first = await presentationFixture(); t.after(first.close)
  const {sources} = await first.publish(), source = sources[0]!
  const scope = {machineId: first.machine.id, generation: first.machine.generation, source}, storage = new Storage()
  let command: Json | undefined
  const box = new UIOutbox(storage, scope, async value => {
    command = value
    await first.ui.resource.send(value, new AbortController().signal)
    throw new Error('Reply lost')
  })
  await assert.rejects(box.submit('save', 'retained once', 'one'), /Reply lost/)
  assert.equal(first.machine.executions.length, 2)
  await first.machine.run(first.machine.executions[1]!.id)
  const publication = await first.ui.surfaces.resolve(source)
  await first.ui.surfaces.publish(publication.owner, 'retire', {...publication, active: false}, source)
  const admitted = (await first.ui.surfaces.interactions(source)).items[0]!
  const oldDeadline = admitted.limits.deadline
  await first.close()
  const reopened = await presentationFixture(new MemoryStore(await Array.fromAsync(first.store.read()))); t.after(reopened.close)
  let resent: Json | undefined
  const again = new UIOutbox(storage, scope, async value => {resent = value; return reopened.ui.resource.send(value, new AbortController().signal)})
  const pending = await again.list()
  assert.deepEqual(pending, [{requestId: 'one', action: 'save', input: 'retained once'}])
  assert.equal(resent, undefined)
  const accepted = await again.retry('one')
  assert.deepEqual(resent, command)
  assert.ok('executionId' in accepted)
  const observed = await again.inspect('one') as any
  assert.equal(observed.outcome.status, 'completed')
  assert.deepEqual((await reopened.machine.state!.get('user', 'ui-notes')).value, ['retained once'])
  assert.equal(reopened.machine.executions.length, 2)
  assert.equal((await reopened.ui.surfaces.interactions(source)).items[0]!.limits.deadline, oldDeadline)
  await again.acknowledge('one')
  assert.deepEqual(await again.list(), [])
})

test('lost client receipt write retains original input, and parallel views do not replace pending records', async () => {
  const storage = new Storage(), sent: Json[] = []
  const send = async (command: Json) => {sent.push(command); storage.fault = 'before'; return receipt}
  const box = new UIOutbox(storage, scope, send)
  await assert.rejects(box.submit('save', {b: 2, a: 1}, 'one'), /Storage/)
  storage.fault = undefined
  assert.deepEqual(await box.list(), [{requestId: 'one', action: 'save', input: {a: 1, b: 2}}])
  const other = new UIOutbox(storage, scope, async command => {sent.push(command); return receipt})
  await assert.rejects(other.submit('save', 'changed', 'one'), /different input/)
  await other.submit('save', {a: 1, b: 2}, 'one')
  assert.deepEqual(sent[0], sent[1])
  await Promise.all([other.submit('save', 'same', 'two'), new UIOutbox(storage, scope, async () => receipt).submit('save', 'same', 'three')])
  assert.deepEqual((await other.list()).map(item => item.requestId), ['one', 'two', 'three'])
})

test('machine, generation and publication scopes never share outboxes or accept stale owner commands', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const source = (await f.publish()).sources[0]!, storage = new Storage()
  const current = {machineId: f.machine.id, generation: f.machine.generation, source}
  const send = (value: Json) => f.ui.resource.send(value, new AbortController().signal)
  const box = new UIOutbox(storage, current, async () => {throw new Error('Offline')})
  await assert.rejects(box.submit('save', 'old', 'one'), /Offline/)
  for (const changed of [{...current, generation: current.generation + 1}, {...current, machineId: 'different'},
    {...current, source: {...source, revision: source.revision + 1}}]) {
    assert.deepEqual(await new UIOutbox(storage, changed, send).list(), [])
  }
  for (const changed of [{...current, generation: current.generation + 1}, {...current, machineId: 'different'}]) {
    await assert.rejects(send({operation: 'act', ...changed, requestId: 'one', action: 'save', input: 'old'}), /identity or generation/)
  }
  await assert.rejects(box.handle({operation: 'submit', requestId: 'one', action: 'save', input: 'old', source}), /Unknown/)
  assert.equal(f.machine.executions.length, 1)
})

test('refusals, unknown outcomes and pending work remain distinct and cannot be silently discarded', async () => {
  const storage = new Storage(); let dispatches = 0; let response: unknown = {refused: 'Allowance exhausted'}
  const box = new UIOutbox(storage, scope, async () => {dispatches++; return response})
  await box.submit('save', 'x', 'refused')
  assert.deepEqual(await box.retry('refused'), response)
  assert.equal(dispatches, 1)
  await box.acknowledge('refused')
  response = {error: 'Unknown failure'}
  await assert.rejects(box.submit('save', 'y', 'uncertain'), /Invalid UI acknowledgement/)
  await assert.rejects(box.acknowledge('uncertain'), /unconfirmed/)
  response = receipt
  await box.retry('uncertain')
  response = {...receipt, outcome: null}
  await assert.rejects(box.acknowledge('uncertain'), /pending/)
  response = {...receipt, outcome: {}}
  await assert.rejects(box.acknowledge('uncertain'), /Invalid UI result/)
  response = {...receipt, outcome: {status: 'failed', content: {error: 'Handler failed'}}}
  await box.acknowledge('uncertain')
  assert.deepEqual(await box.list(), [])
  const before = dispatches
  await assert.rejects(box.submit('save', Number.NaN, 'invalid'), /JSON/)
  await assert.rejects(box.submit('save', 'x'.repeat(65537), 'large'), /64 KiB/)
  assert.equal(dispatches, before)
})

test('recorded deadline and unknown execution outcomes can be observed without replaying their work', async () => {
  for (const status of ['deadline', 'unknown']) {
    let dispatches = 0
    const box = new UIOutbox(new Storage(), scope, async value => {
      if ((value as {operation: string}).operation === 'act') {dispatches++; return receipt}
      return {...receipt, outcome: {status, content: 'Retained execution diagnostic'}}
    })
    await box.submit('save', 'original', 'one')
    assert.equal((await box.inspect('one') as any).outcome.status, status)
    await box.retry('one')
    assert.equal(dispatches, 1)
    await box.acknowledge('one')
    assert.deepEqual(await box.list(), [])
  }
})
