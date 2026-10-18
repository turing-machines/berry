import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type {Machine} from '../machine/machine.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {TestComponent} from './fixtures/component.ts'

const sorted = (values: readonly string[]) => [...values].sort()

test('the host ceiling follows the app three ways: what it newly declares joins, what it withdraws leaves, the person\'s and host\'s changes stay', async () => {
  const history = await History.open(new MemoryStore(), () => 'ceiling')
  const state = new State(history), ceiling = new MachinePermissions(state)
  await ceiling.initialize(['read', 'write', 'mail'])
  const removed = await ceiling.read()
  await ceiling.select(removed.version, ['read', 'write'])
  // Without a followed declaration the ceiling follows from the one it was initialized from.
  let reads = 0
  const declared = (permissions: readonly string[]) => () => {reads++; return permissions}
  await ceiling.follow('sha256:' + '1'.repeat(64), declared(['read', 'write', 'mail', 'profile']), ['read', 'write', 'mail'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['profile', 'read', 'write'], 'A newly declared permission joins; a removed one stays removed')
  const followed = await state.get('machine.permissions', 'declared'), revision = history.revision
  await ceiling.follow('sha256:' + '1'.repeat(64), declared(['unread']), ['read'])
  assert.equal(reads, 1, 'An unchanged distribution is not read again')
  assert.equal(history.revision, revision)
  await ceiling.follow('sha256:' + '2'.repeat(64), declared(['read', 'write', 'mail', 'profile', 'export']), ['read'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['export', 'profile', 'read', 'write'])
  assert.notEqual((await state.get('machine.permissions', 'declared')).version, followed.version)
  const granted = await ceiling.read()
  await ceiling.select(granted.version, [...granted.permissions, 'harness.sessions'])
  await ceiling.follow('sha256:' + '3'.repeat(64), declared(['read', 'mail', 'profile', 'export']), ['read'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['export', 'harness.sessions', 'profile', 'read'],
    'A permission the app withdrew leaves; a host-written grant and a removal stay')
  // Accepted host work still holding a withdrawn permission keeps it until that work ends.
  await ceiling.follow('sha256:' + '4'.repeat(64), declared(['read', 'profile']), ['read'], ['export'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['export', 'harness.sessions', 'profile', 'read'])
  await ceiling.follow('sha256:' + '4'.repeat(64), declared(['read', 'profile']), ['read'], ['export'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['export', 'harness.sessions', 'profile', 'read'], 'A draining follow is tried again')
  await ceiling.follow('sha256:' + '4'.repeat(64), declared(['read', 'profile']), ['read'])
  assert.deepEqual(sorted((await ceiling.read()).permissions), ['harness.sessions', 'profile', 'read'], 'It leaves once nothing holds it')
  await history.close()
})

test('a reopened machine follows the permissions its newer distribution declares', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ceiling-follow-')), declaration = join(directory, 'machine.yaml')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const tool = (id: string): Binding => ({id, version: '1', tool: {definition: {name: id, description: 'Controlled ' + id},
    execute: async () => ({isError: false, content: id})}})
  const initial = {models: {preference: []}, packages: {held: {version: '1'}}, capabilities: ['read', 'profile'], entry: null, permissions: ['read'],
    limits: {calls: 64, steps: 192, concurrency: 1, timeout: 60000}}
  let store = new MemoryStore(), host: HostComponents | undefined, machine: Machine | undefined
  const open = async () => {
    const bytes = await buildAssembly(declaration)
    const component = new TestComponent<ComponentContribution, []>('held', [], () => ({value: {bindings: [tool('read'), tool('profile')]}}))
    host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{targets: ['read', 'profile'], component}]).open()
    machine = (await openAssembly(store, bytes, host, {}, async () => {throw new Error('No network in the ceiling witness')}, host.code)).machine
  }
  const close = async () => {
    await host?.close(); await machine?.close()
    store = new MemoryStore(await Array.fromAsync(store.read()))
    host = undefined; machine = undefined
  }
  t.after(close)
  await writeFile(declaration, stringify(initial))
  await open()
  assert.deepEqual((await new MachinePermissions(machine!.state!).read()).permissions, ['read'])
  await close()
  await writeFile(declaration, stringify({...initial, permissions: ['read', 'profile']}))
  await open()
  assert.deepEqual(sorted((await new MachinePermissions(machine!.state!).read()).permissions), ['profile', 'read'],
    'A permission the newer app declares joins the saved ceiling')
})

test('a reopened machine follows the host capabilities its newer distribution declares and withdraws', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-capabilities-follow-')), declaration = join(directory, 'machine.yaml')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const tool = (id: string): Binding => ({id, version: '1', tool: {definition: {name: id, description: 'Controlled ' + id},
    execute: async () => ({isError: false, content: id})}})
  // A renamed capability: the newer app offers it from its own component.
  const initial = {models: {preference: []}, packages: {held: {version: '1'}, renamed: {version: '1'}}, capabilities: ['read'], entry: null, permissions: ['read'],
    limits: {calls: 64, steps: 192, concurrency: 1, timeout: 60000}}
  let store = new MemoryStore(), host: HostComponents | undefined, machine: Machine | undefined
  const open = async () => {
    const bytes = await buildAssembly(declaration)
    const held = new TestComponent<ComponentContribution, []>('held', [], () => ({value: {bindings: [tool('read')]}}))
    const renamed = new TestComponent<ComponentContribution, []>('renamed', [], () => ({value: {bindings: [tool('session.read')]}}))
    host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes),
      [{targets: ['read'], component: held}, {targets: ['session.read'], component: renamed}]).open()
    machine = (await openAssembly(store, bytes, host, {}, async () => {throw new Error('No network in the capability witness')}, host.code)).machine
  }
  const close = async () => {
    await host?.close(); await machine?.close()
    store = new MemoryStore(await Array.fromAsync(store.read()))
    host = undefined; machine = undefined
  }
  t.after(close)
  const selected = async () => {
    const source = await machine!.state!.get('machine.configuration', 'source')
    return {version: source.version, capabilities: (await machine!.value((source.value as {$ref: string}).$ref) as {capabilities: readonly string[]}).capabilities}
  }
  await writeFile(declaration, stringify(initial))
  await open()
  assert.deepEqual((await selected()).capabilities, ['read'])
  await close()
  await writeFile(declaration, stringify({...initial, capabilities: ['read', 'session.read']}))
  await open()
  const followed = await selected()
  assert.deepEqual(followed.capabilities, ['read', 'session.read'], 'A capability the newer app declares joins the retained selection')
  await close()
  await open()
  assert.deepEqual(await selected(), followed, 'An unchanged distribution changes nothing')
  await close()
  await writeFile(declaration, stringify({...initial, capabilities: ['session.read']}))
  await open()
  assert.deepEqual((await selected()).capabilities, ['session.read'], 'A capability the newer app withdrew leaves the retained selection')
})
