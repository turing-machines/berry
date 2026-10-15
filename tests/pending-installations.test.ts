import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Agents} from '../machine/agents.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import type {Binding} from '../machine/control/step.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {FaultStore} from './helpers.ts'
import {Server} from '../server/http.ts'
import {Api} from '../clients/shared/api.ts'

const bytes = packageBundle(buildComposition([{path: 'bridge.md', content: `---
name: bridge
description: Invoke one declared external capability.
language: javascript
tools: [external]
---
export default (_, tools) => tools.external({text: 'Deliberate input'})`}], 'bridge', [], ['external']),
{name: 'test/pending-bridge', version: '1'}, {bridge: {title: 'Pending bridge', description: 'A saved installation request.', entry: 'bridge'}})
const limits = {calls: 4, steps: 16, concurrency: 1, timeout: 10000}

test('deferred preparation retains its reviewed connection through restart without choosing a same-name supplier', async t => {
  const code = new JavaScript()
  let store = new MemoryStore()
  const effects: string[] = []
  const binding = (id: string): Binding => ({id, version: 'original', tool: {
    definition: {name: id, description: 'Observe the selected supplier'},
    execute: async () => {effects.push(id); return {isError: false, content: id}}}})
  const open = (bindings: Binding[]) => compose(store, bindings, 1,
    {load: compositionLoader(new ModelCatalog([]), ['external', 'chosen.external'], code)})
  let machine = await open([binding('external')])
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.admit(bytes)
  const change = {id: 'chosen', version: 0, root, permissions: ['chosen.external'], connections: {external: 'chosen.external'}}
  const clock = new SystemClock(), token = 'pending-connections-controlled-token'
  const host = new Server(machine, new Agents(machine, {limits}, clock), {token, limits}, clock)
  const api = new Api({url: await host.listen(), token}, fetch, 'poll')
  try {
    const signal = new AbortController().signal
    const review = await api.reviewInstallation(change.id, 0, root, signal, change.permissions, change.connections)
    await assert.rejects(api.applyInstallation(change.id, 0, root, review.review, signal, change.permissions, {external: 'external'}), /review|changed/)
    await api.applyInstallation(change.id, 0, root, review.review, signal, change.permissions, change.connections)
    assert.deepEqual((await api.installations(signal))[0]!.connections, change.connections)
  } finally {await host.close()}
  await machine.prepareRequestedInstallations()
  assert.equal(machine.installations.length, 0)
  assert.deepEqual(machine.selections[0]!.connections, change.connections)
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open([binding('external'), binding('chosen.external')])
  await machine.prepareRequestedInstallations()
  const selection = machine.selections[0]!
  assert.ok(selection.preparation)
  assert.deepEqual(machine.installations[0]!.installation.connections, change.connections)
  assert.deepEqual(effects, [])
  const instance = await machine.invoke(selection.preparation!, 'bridge', null,
    {calls: 4, steps: 16, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(instance), {status: 'completed', content: 'chosen.external'})
  assert.deepEqual(effects, ['chosen.external'])
})

test('selected package intent survives restart, respects the receiving ceiling and gains readiness without starting work', async t => {
  const code = new JavaScript(), clock = new SystemClock(), effects: unknown[] = []
  let store = new MemoryStore()
  const binding: Binding = {id: 'external', version: 'original', tool: {
    definition: {name: 'external', description: 'Execute only a deliberate invocation.'},
    execute: async input => {effects.push(input); return {isError: false, content: 'Observed'}}}}
  const open = (bindings: readonly Binding[], grants: readonly string[]) => compose(store, bindings, 1,
    {load: compositionLoader(new ModelCatalog([]), grants, code)})
  let machine = await open([], ['external'])
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.admit(bytes), change = {id: 'chosen', version: 0, root, permissions: ['external']}
  const review = await machine.reviewInstallation(change)
  assert.equal(review.update.activation, 'next-host-open')
  assert.deepEqual(review.permissions.after, ['external'])
  assert.equal(machine.selections.length, 0, 'Review does not select or launch')
  const selected = await machine.updateInstallation(change, review.review)
  let agents = new Agents(machine, {limits}, clock)
  const publicId = agents.pending()[0]!.agents[0]!.id
  assert.deepEqual(agents.list(), [])
  await assert.rejects(agents.start(publicId, undefined, 'must-not-start'), /Unknown public agent/)
  await machine.prepareRequestedInstallations()
  assert.match(agents.pending()[0]!.reason, /unavailable/)
  assert.equal(machine.installations.length, 0)
  assert.deepEqual(machine.selections[0], selected)
  assert.deepEqual(effects, [])
  const original = await Array.fromAsync(store.read())
  const reopen = async (bindings: readonly Binding[], grants: readonly string[]) => {
    await machine.close(); store = new MemoryStore(await Array.fromAsync(store.read()))
    machine = await open(bindings, grants); agents = new Agents(machine, {limits}, clock)
    await machine.prepareRequestedInstallations()
  }
  await reopen([binding], [])
  assert.match(agents.pending()[0]!.reason, /exceeds the machine grant/)
  assert.deepEqual(machine.selections[0], selected, 'Availability cannot widen the saved or current ceiling')
  await reopen([binding], ['external'])
  assert.deepEqual(agents.pending(), [])
  assert.equal(agents.list()[0]!.id, publicId)
  assert.equal(agents.list()[0]!.available, true)
  assert.equal(machine.selections[0]!.root, root)
  assert.deepEqual(machine.installations[0]!.installation.permissions, ['external'])
  assert.deepEqual(machine.executions, [])
  assert.deepEqual(effects, [])
  assert.deepEqual((await Array.fromAsync(store.read())).slice(0, original.length), original)
  const execution = await agents.start(publicId, undefined, 'explicit-start')
  assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'Observed'})
  assert.equal(effects.length, 1)
  await machine.prepareRequestedInstallations()
  assert.equal(machine.installations.length, 1)
  assert.equal(effects.length, 1)
  const accepted = machine.selections[0]!.preparation
  // The current installation contract permits an explicit deferred update on
  // the same selection while keeping the accepted instance and preparation.
  const queued = await machine.selectInstallation('chosen', machine.selections[0]!.version, root, ['external'])
  assert.equal(queued.root, root); assert.equal(queued.preparation, undefined)
  assert.equal(machine.inspect(execution).outcome!.status, 'completed')
  await machine.prepareRequestedInstallations()
  assert.equal(machine.selections[0]!.preparation, accepted)
  assert.equal(agents.list()[0]!.available, true)
  assert.equal(effects.length, 1)
})

test('removal and changed review conditions defeat a queued installation without resurrecting content', async t => {
  const code = new JavaScript(), store = new MemoryStore()
  const machine = await compose(store, [], 1, {load: compositionLoader(new ModelCatalog([]), ['external'], code)})
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.admit(bytes), change = {id: 'chosen', version: 0, root, permissions: ['external']}
  const stale = await machine.reviewInstallation(change)
  await new MachinePermissions(machine.state!).select(0, [])
  await assert.rejects(machine.updateInstallation(change, stale.review), /review|changed/)
  assert.equal(machine.selections.length, 0)
  const selected = await machine.selectInstallation(change.id, change.version, root, change.permissions)
  const reordered = await machine.reviewInstallation({id: 'another', version: 0, root, permissions: ['later', 'external']})
  const other = await machine.updateInstallation({id: 'another', version: 0, root, permissions: ['external', 'later']}, reordered.review)
  assert.deepEqual(other.permissions, ['external', 'later'], 'Permission sets are canonical across review and confirmation')
  await machine.selectInstallation('another', other.version, null)
  const removal = machine.selectInstallation('chosen', selected.version, null)
  await Promise.all([removal, machine.prepareRequestedInstallations()])
  assert.equal(machine.selections[0]!.root, null)
  assert.deepEqual(machine.pendingInstallations, [])
  assert.deepEqual(machine.installations, [])
  await assert.rejects(machine.selectInstallation('chosen', selected.version, root, ['external']), /version|changed|conflict/i)
  await machine.close()
  const restored = await compose(new MemoryStore(await Array.fromAsync(store.read())), [], 1,
    {load: compositionLoader(new ModelCatalog([]), ['external'], code)})
  try {
    await restored.prepareRequestedInstallations()
    assert.equal(restored.selections[0]!.root, null)
    assert.deepEqual(restored.pendingInstallations, [])
  } finally {await restored.close()}
})

test('interrupted preparation or selection retains the original request and never publishes unacknowledged readiness', async () => {
  for (const offset of [0, 1]) for (const after of [false, true]) {
    const store = new FaultStore(), code = new JavaScript()
    let effects = 0
    const bindings: Binding[] = [{id: 'external', version: 'original', tool: {
      definition: {name: 'external', description: 'A deliberate external operation.'},
      execute: async () => {effects++; return {isError: false, content: 'Observed'}}}}]
    const load = compositionLoader(new ModelCatalog([]), ['external'], code)
    const machine = await compose(store, bindings, 1, {load})
    try {
      const root = await machine.admit(bytes)
      const selected = await machine.selectInstallation('original', 0, root, ['external'])
      const prefix = await Array.fromAsync(store.read())
      store.failAt = machine.revision + offset
      store.after = after
      await assert.rejects(machine.prepareRequestedInstallations(), /Injected/)
      assert.equal(machine.available, false)
      assert.deepEqual(machine.selections, [selected], 'Unacknowledged readiness is never published')
      assert.equal(effects, 0)
      const retained = await Array.fromAsync(store.read())
      assert.deepEqual(retained.slice(0, prefix.length), prefix)
      await machine.close()
      const reopened = await compose(new MemoryStore(retained), bindings, 1, {load})
      try {
        assert.equal(reopened.selections[0]!.id, selected.id)
        assert.equal(!!reopened.selections[0]!.preparation, offset === 1 && after,
          'Only a durably selected preparation is ready on reopening')
        await reopened.prepareRequestedInstallations()
        assert.equal(reopened.selections.length, 1)
        assert.equal(reopened.selections[0]!.root, root)
        assert.equal(reopened.installations.length, 1, 'A retained preparation is reused without duplicate acceptance')
        assert.deepEqual(reopened.pendingInstallations, [])
        assert.deepEqual(reopened.executions, [])
        assert.equal(effects, 0)
      } finally {await reopened.close()}
    } finally {await machine.close(); await code.close()}
  }
})

test('a selected agent whose component Tool changed is prepared again with its saved grants, never across a reconfigured supplier', async t => {
  const code = new JavaScript(), clock = new SystemClock(), effects: string[] = []
  let store = new MemoryStore()
  const binding = (version: string, description: string, configured = 0): Binding => ({id: 'external', version, supplier: {component: 'external', configured}, tool: {
    definition: {name: 'external', description}, execute: async () => {effects.push(version); return {isError: false, content: version}}}})
  const open = (bindings: readonly Binding[]) => compose(store, bindings, 1, {load: compositionLoader(new ModelCatalog([]), ['external'], code)})
  let machine = await open([binding('original', 'Original contract')])
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.admit(bytes)
  await machine.selectInstallation('chosen', 0, root, ['external'])
  await machine.prepareRequestedInstallations()
  const original = machine.selections[0]!
  const reopen = async (bindings: readonly Binding[]) => {
    await machine.close(); store = new MemoryStore(await Array.fromAsync(store.read())); machine = await open(bindings)
  }
  await reopen([])
  await machine.prepareRequestedInstallations()
  assert.deepEqual(machine.selections[0], original, 'A missing Tool leaves the selection and its preparation exact')
  assert.match(machine.installations[0]!.reason!, /Unavailable resources: external/)
  const prefix = await Array.fromAsync(store.read())
  await reopen([binding('changed', 'Changed contract')])
  assert.equal(new Agents(machine, {limits}, clock).list()[0]!.available, false)
  await machine.prepareRequestedInstallations()
  const updated = machine.selections[0]!, agents = new Agents(machine, {limits}, clock)
  assert.notEqual(updated.preparation, original.preparation)
  assert.equal(updated.root, root)
  const prepared = machine.installations.find(item => item.root === updated.preparation)!
  const retained = machine.installations.find(item => item.root === original.preparation)!
  assert.deepEqual(prepared.installation.permissions, retained.installation.permissions)
  assert.equal(retained.available, false, 'The accepted original preparation remains exact')
  assert.equal(agents.list()[0]!.available, true)
  assert.deepEqual((await Array.fromAsync(store.read())).slice(0, prefix.length), prefix)
  assert.deepEqual(await machine.run(await agents.start(agents.list()[0]!.id, undefined, 'after-update')), {status: 'completed', content: 'changed'})
  assert.deepEqual(effects, ['changed'])
  // A supplier configured after the selection may act on another account.
  await reopen([binding('reconfigured', 'Reconfigured contract', updated.version + 1)])
  await machine.prepareRequestedInstallations()
  assert.deepEqual(machine.selections[0], updated, 'A reconfigured supplier waits for explicit preparation')
  assert.equal(new Agents(machine, {limits}, clock).list()[0]!.available, false)
  const {supplier: _, ...machineOwned} = binding('machine-owned', 'Machine-owned contract')
  await reopen([machineOwned as Binding])
  await machine.prepareRequestedInstallations()
  assert.deepEqual(machine.selections[0], updated, 'A Tool without a component supplier is never renewed implicitly')
})
