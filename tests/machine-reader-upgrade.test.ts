import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import type {Binding} from '../machine/control/step.ts'
import {buildComposition} from '../native/build.ts'

test('an existing machine can authorize the newly supplied reader without granting it implicitly', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reader-permission-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  await writeFile(join(directory, 'assembly.yaml'), "capabilities: []\npackages: {}\npermissions: []\nentry: null\nlimits:\n  calls: 16\n  steps: 64\n  concurrency: 1\n  timeout: 30000\n")
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const noNetwork: typeof fetch = async () => {throw new Error('No external work in this witness')}
  const program = buildComposition([{path: 'read.md', content: "---\nname: read\ndescription: Read public machine metadata\nlanguage: javascript\ntools: [machine.catalog.read]\n---\nexport default (_, tools) => tools[\"machine.catalog.read\"]({})"}], 'read', [], ["machine.catalog.read"])
  const store = new MemoryStore(), host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const original = await openAssembly(store, bytes, host, {}, noNetwork, runtime)
  let journal: string[]
  try {
    assert.ok(original.machine.targets.some(target => target.id === "machine.catalog.read"), 'Availability must permit ordinary permission review')
    assert.ok(!(await host.permissions(original.machine)).includes("machine.catalog.read"), 'Discovery does not grant use')
    await assert.rejects(original.machine.prepare(program, ["machine.catalog.read"]), /exceeds the machine grant/)
    const administration = host.channels(original.machine).find(channel => channel.name === 'components')!
    const before = await administration.read(AbortSignal.timeout(10000)) as any
    await administration.send({action: 'permissions', version: before.permissions.selected.version, permissions: ["machine.catalog.read"]}, AbortSignal.timeout(10000))
    const liveRoot = await original.machine.prepare(program, ["machine.catalog.read"])
    assert.ok(original.machine.installations.some(item => item.root === liveRoot), 'Explicit authorization applies without reopening')
    journal = await Array.fromAsync(store.read())
  } finally {await host.close(); await original.machine.close()}
  const reopenedHost = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const reopened = await openAssembly(new MemoryStore(journal!), bytes, reopenedHost, {}, noNetwork, runtime)
  try {
    const root = await reopened.machine.prepare(program, ["machine.catalog.read"])
    const id = await reopened.machine.invoke(root, 'read', null, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 30000})
    const result = await reopened.machine.run(id)
    assert.equal(result.status, 'completed')
    assert.equal((result.content as any).values['$.machine.summary'].contract, 'machine-description-v4')
  } finally {await reopenedHost.close(); await reopened.machine.close()}
})

for (const revision of [2, 3] as const) test(`removed reader v${revision} is not aliased to the current contract or silently reselected`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reader-upgrade-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  const expected = JSON.parse(await readFile(new URL(`./fixtures/machine-reader-v${revision}.json`, import.meta.url), 'utf8'))
  const limits = {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 30000}
  const noNetwork: typeof fetch = async () => {throw new Error('No external work in this witness')}
  await writeFile(join(directory, 'assembly.yaml'), 'capabilities:\n  - get_machine\npackages: {}\npermissions:\n  - get_machine\nentry: null\nlimits:\n  calls: 16\n  steps: 64\n  concurrency: 1\n  timeout: 30000\n')
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const program = buildComposition([{path: 'read.md', content: "---\nname: read\ndescription: Read the selected contract\nlanguage: javascript\ninput: {type: object}\ntools: [machine.catalog.read]\n---\nexport default (input, tools) => tools[\"machine.catalog.read\"](input)"}], 'read', [], ["machine.catalog.read"])
  const predecessor = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read the selected contract\nlanguage: javascript\ninput: {type: object}\ntools: [get_machine]\n---\nexport default (input, tools) => tools.get_machine(input)'}], 'read', [], ['get_machine'])
  let store = new MemoryStore()
  const original = await openAssembly(store, bytes, {bind: async () => {
    return [{id: expected.id, version: expected.version, tool: {definition: expected.definition,
      execute: async () => {throw new Error('Historical implementation must never execute')}}} satisfies Binding]
  }}, {}, noNetwork, runtime)
  const root = await original.machine.prepare(predecessor, ['get_machine'])
  await original.machine.selectInstallation('reader', 0, root)
  const selected = original.machine.selections, prepared = original.machine.installations[0]!.installation
  const journal = await Array.fromAsync(store.read())
  await original.machine.close()
  store = new MemoryStore(journal)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const upgraded = await openAssembly(store, bytes, host, {}, noNetwork, runtime)
  try {
    const machine = upgraded.machine
    assert.deepEqual(machine.selections, selected)
    assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, prepared)
    assert.match(machine.installations.find(item => item.root === root)!.reason!, /Unavailable resources: get_machine/)
    const refused = await machine.invoke(root, 'read', {}, limits)
    assert.match(JSON.stringify(await machine.run(refused)), /resource_unavailable/)
    assert.notDeepEqual(machine.targets.find(target => target.id === "machine.catalog.read"), expected)
    assert.deepEqual(machine.installations[0]!.installation.bindings.find(target => target.id === 'get_machine'), expected, 'The original unavailable contract remains exact')
    assert.equal(machine.hasTarget(expected), false, 'A retained contract installs no refusal callable')
    const administration = host.channels(machine).find(channel => channel.name === 'components')!
    const before = await administration.read(AbortSignal.timeout(10000)) as any
    await administration.send({action: 'permissions', version: before.permissions.selected.version,
      permissions: ['get_machine', 'machine.catalog.read']}, AbortSignal.timeout(10000))
    const fresh = await machine.prepare(program, ["machine.catalog.read"])
    assert.notEqual(fresh, root)
    const next = await machine.invoke(fresh, 'read', {select: ['$.machine', '$.machine.software.agents']}, limits)
    const current = await machine.run(next)
    assert.equal(current.status, 'completed')
    const value = (current.content as any).values['$.machine']
    assert.equal(value.observation.contract, 'machine-description-v4')
    assert.ok(value.agents && value.work)
    assert.equal(value.software.agents, undefined, 'No alias in the current contract')
    assert.match((current.content as any).unavailable['$.machine.software.agents'], /unavailable/)
    assert.deepEqual(machine.selections, selected, 'A new preparation cannot replace the saved selection')
  } finally {await host.close(); await upgraded.machine.close()}
})
