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
