import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {HostComponents} from '../composition/components.ts'
import {Component} from '../machine/component.ts'
import type {ComponentRecord} from '../machine/components.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {ComponentHost} from '../components/host.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestComponent} from './fixtures/component.ts'

class EnvironmentComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'host-environment', revision: '1', dependencies: [], capabilities: []}
  readonly #host: ComponentHost
  constructor(host: ComponentHost, installation: ComponentRecord) {super(installation.id); this.#host = host}
  start() {return {environment: this.#host.environment}}
}

test('host construction retains the selected workspace before opening', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-options-'))
  const original = join(directory, 'original'), replacement = join(directory, 'replacement')
  await Promise.all([mkdir(original), mkdir(replacement)])
  await writeFile(join(original, 'identity.txt'), 'original')
  await writeFile(join(replacement, 'identity.txt'), 'replacement')
  const options = {workspace: original, state: join(directory, 'machine.sqlite'), environment: {}}
  const host = new HostComponents(options, [], {packages: []})
  t.after(async () => {await host.close(); await rm(directory, {recursive: true, force: true})})
  options.workspace = replacement
  await host.open()
  assert.equal(new TextDecoder().decode((await host.files!.read('identity.txt', AbortSignal.timeout(1000))).content), 'original')
})

test('later component construction receives the originally selected host environment', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-environment-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const options = {workspace, state: join(directory, 'machine.sqlite'), environment: {CAPTURED: 'original'}}
  const host = await new HostComponents(options, [], {packages: [{package: 'host-environment@1'}], capabilities: []}, [], [], [EnvironmentComponent]).open()
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  options.environment.CAPTURED = 'replacement'
  await host.bind(machine, [], {version: 'controlled', entries: () => []})
  assert.equal(host.environment(machine).get('CAPTURED'), 'original')
})

test('machine binding captures its permission ceiling before opening the host', async t => {
  const host = new HostComponents(undefined, undefined, {packages: [], capabilities: []})
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  const grants: string[] = []
  const binding = host.bind(machine, grants, {version: 'test', entries: () => []})
  grants.push("machine.state.read")
  await binding
  assert.deepEqual(await host.permissions(machine), [], 'Mutation after invocation cannot add a saved host grant')
})

for (const boundary of ['constructor', 'bind'] as const) test(`${boundary} captures the machine package selection before construction`, async t => {
  let starts = 0
  const component = new TestComponent('original', [], () => {starts++; return {value: {}}})
  const request = {package: 'original@1', enabled: true}
  const configuration = {packages: [request], capabilities: []}
  const host = new HostComponents(undefined, undefined, boundary === 'constructor' ? configuration : {packages: []}, [{component, targets: []}])
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  let binding: Promise<unknown>
  if (boundary === 'constructor') {
    request.enabled = false
    binding = host.bind(machine, [], {version: 'test', entries: () => []})
  } else {
    binding = host.bind(machine, [], {version: 'test', entries: () => []}, configuration)
    request.enabled = false
  }
  await binding
  assert.equal(starts, 1, 'The admitted package choice is a value, not a mutable caller-owned object')
  const selected = await machine.state!.get('machine.components', 'original')
  assert.equal((selected.value as {enabled: boolean}).enabled, true)
})

for (const opened of [false, true]) test(`immediate release withdraws a binding with host already open: ${opened}`, async t => {
  let bindings = 0
  const supplier = new TestComponent('supplier', [], () => ({value: {
    bind: async () => {bindings++; return {value: {bindings: []}}},
  }}))
  const host = new HostComponents(undefined, undefined, {packages: [{package: 'supplier@1'}]}, [{component: supplier, targets: []}])
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await host.close(); await machine.close()})
  if (opened) await host.open()
  const binding = host.bind(machine, [], {version: 'test', entries: () => []})
  const outcome = binding.then(() => 'published', () => 'withdrawn')
  await host.release(machine)
  assert.equal(await outcome, 'withdrawn', 'Invoking bind already owns the attachment before its first continuation')
  assert.equal(bindings, 0, 'A withdrawn attachment must not open its supplier binding')
  assert.throws(() => host.channels(machine), /unavailable/)
  await host.bind(machine, [], {version: 'test', entries: () => []})
  assert.equal(bindings, 1, 'A new explicit binding is admitted after confirmed release')
})
