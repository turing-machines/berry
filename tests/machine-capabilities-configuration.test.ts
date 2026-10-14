import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type {Json} from '../machine/memory/value.ts'

test('explicit host catalog update survives reopening without changing grants or retained declarations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-capabilities-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const manifest = join(directory, 'machine.yaml')
  await writeFile(manifest, 'packages: {}\nmodels: {preference: []}\ncapabilities: [get_state]\npermissions: []\nlimits: {calls: 16, steps: 48, concurrency: 1, timeout: 60000}\n')
  const bytes = await buildAssembly(manifest)
  let store = new MemoryStore()
  const open = async () => {
    const installed = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), []).open()
    const opened = await openAssembly(store, bytes, installed, {}, fetch, installed.code)
    return {installed, ...opened, close: async () => {
      await installed.close(); await opened.machine.close()
      store = new MemoryStore(await Array.fromAsync(store.read()))
    }}
  }
  let owner = await open()
  t.after(() => owner.close())
  const original = await owner.machine.state!.get('machine.configuration', 'source')
  const originalValue = await owner.machine.value((original.value as {$ref: string}).$ref)
  const permissions = await new MachinePermissions(owner.machine.state!).read()
  const configuration = () => owner.installed.channels(owner.machine).find(channel => channel.name === 'configuration')!
  const signal = () => AbortSignal.timeout(10000)
  const before = await configuration().read(signal()) as any
  assert.deepEqual(before.capabilities.selected, ['get_state'])
  assert.ok(!owner.machine.targets.some(target => target.id === 'machine.state.read'))
  for (const capabilities of [['machine.state.read', 'machine.state.read'], [42], ['']])
    await assert.rejects(configuration().send({action: 'capabilities', version: original.version, capabilities} as Json, signal()))
  assert.deepEqual(await owner.machine.state!.get('machine.configuration', 'source'), original)
  const changed = await configuration().send({action: 'capabilities', version: original.version, capabilities: ['machine.state.read']}, signal()) as any
  assert.equal(changed.capabilities.reopenRequired, true)
  assert.deepEqual(changed.capabilities.applied, ['get_state'])
  assert.deepEqual(await new MachinePermissions(owner.machine.state!).read(), permissions)
  await assert.rejects(configuration().send({action: 'capabilities', version: original.version, capabilities: []}, signal()), /version conflict/)
  assert.deepEqual(await owner.machine.value((original.value as {$ref: string}).$ref), originalValue)
  await owner.close(); owner = await open()
  const after = await configuration().read(signal()) as any
  assert.equal(after.capabilities.reopenRequired, false)
  assert.deepEqual(after.capabilities.selected, ['machine.state.read'])
  assert.ok(owner.machine.targets.some(target => target.id === 'machine.state.read'))
  assert.ok(!owner.machine.targets.some(target => target.id === 'get_state'))
  assert.deepEqual(await new MachinePermissions(owner.machine.state!).read(), permissions)
})
