import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Component} from '../machine/component.ts'
import {ComponentManager, type ComponentRecord, type ComponentSnapshot} from '../machine/components.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {ComponentHost} from '../components/host.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

async function fixture(t: TestContext, mode: 'environment' | 'channel' | 'waiting') {
  const root = await mkdtemp(join(tmpdir(), 'berry-live-admission-'))
  const closed: string[] = [], opened: string[] = []
  const entering = Promise.withResolvers<void>(), opening = Promise.withResolvers<void>()
  class Supplier extends Component<ComponentContribution> {
    static readonly package = {id: 'live-fixture', revision: '1', dependencies: [], capabilities: ['probe']}
    constructor(_host: ComponentHost, record: ComponentRecord) {super(record.id)}
    start(): ComponentContribution {
      const failing = this.id === 'first'
      return {...(failing && mode === 'environment' ? {environment: {unexpected: 'value'}} : {}),
        bind: () => ({value: {bindings: [{id: 'probe', version: this.id, tool: {definition: {name: 'probe', description: 'Observe the accepted supplier'},
          execute: async () => ({isError: false, content: this.id})}}], channels: [{name: 'fixture-feed', read: async () => null,
          send: async () => {throw new Error('Observation channel has no commands')}, subscribe: async function* () {yield null},
          open: async () => {
            opened.push(this.id)
            if (failing && mode === 'channel') throw new Error('Channel admission refused')
            if (failing && mode === 'waiting') {entering.resolve(); await opening.promise}
          }}]}, close: async () => {closed.push(this.id + ':attachment')}})}
    }
    override async close() {closed.push(this.id + ':component')}
  }
  await writeFile(join(root, 'assembly.yaml'), "packages: {}\ncapabilities: []\npermissions: []\nentry: null\nlimits:\n  calls: 4\n  steps: 8\n  concurrency: 1\n  timeout: 10000\n")
  const bytes = await buildAssembly(join(root, 'assembly.yaml'))
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [], [], [Supplier]).open()
  const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {opening.resolve(); await host.close(); await machine.close(); await rm(root, {recursive: true, force: true})})
  const manager = new ComponentManager(machine.state!, [Supplier.package])
  const select = (id: string) => manager.select(id, 0, {package: Supplier.package.id, revision: Supplier.package.revision, enabled: true})
  const signal = AbortSignal.timeout(15000)
  return {host, machine, closed, opened, entering, opening, select, signal,
    inspect: () => host.channels(machine).find(channel => channel.name === 'components')!.read(signal) as Promise<ComponentSnapshot>}
}

test('rejected live environment admission releases its owners and capability names', async t => {
  const f = await fixture(t, 'environment')
  await f.select('first')
  await assert.rejects(f.host.activate(f.machine, ['first'], f.signal), /reopening|Channel admission refused/)
  assert.deepEqual(f.closed, ['first:attachment', 'first:component'])
  assert.equal(f.machine.targets.some(target => target.id === 'probe'), false)
  assert.equal(f.host.channels(f.machine).some(channel => channel.name === 'fixture-feed'), false)
  const observation = (await f.inspect()).activation.bindings.find(item => item.id === 'first')!
  assert.equal(observation.status, 'failed')
  assert.deepEqual(f.opened, [], 'Rejected roles cannot open public channels')
  await f.select('second')
  await f.host.activate(f.machine, ['second'], f.signal)
  assert.equal(f.machine.targets.find(target => target.id === 'probe')!.version, 'second')
  assert.equal((await f.inspect()).activation.bindings.find(item => item.id === 'second')!.status, 'ready')
  await f.host.close()
  assert.deepEqual(f.closed, ['first:attachment', 'first:component', 'second:attachment', 'second:component'])
})

test('failed background channel acquisition does not revoke admitted Tools and remains owned through release', async t => {
  const f = await fixture(t, 'channel')
  await f.select('first')
  await f.host.activate(f.machine, ['first'], f.signal)
  assert.deepEqual(f.opened, ['first'])
  assert.deepEqual(f.closed, [], 'Acquisition failure cannot discard an admitted supplier')
  assert.equal(f.machine.targets.find(target => target.id === 'probe')!.version, 'first')
  assert.equal((await f.inspect()).activation.bindings.find(item => item.id === 'first')!.status, 'ready',
    'Binding admission and external connection are distinct readiness facts')
  await f.host.release(f.machine)
  assert.deepEqual(f.closed, ['first:attachment', 'first:component'])
  assert.deepEqual(f.opened, ['first'], 'Release never retries acquisition')
})

test('host release joins background resource acquisition before disposing its admitted owner', async t => {
  const f = await fixture(t, 'waiting')
  await f.select('first')
  const activation = f.host.activate(f.machine, ['first'], f.signal)
  await f.entering.promise
  await activation
  assert.equal(f.machine.targets.find(target => target.id === 'probe')!.version, 'first')
  let released = false
  const release = f.host.release(f.machine).then(() => {released = true})
  await Promise.resolve()
  assert.equal(released, false)
  assert.deepEqual(f.closed, [])
  f.opening.resolve()
  await release
  assert.equal(released, true)
  assert.deepEqual(f.closed, ['first:attachment', 'first:component'])
})
