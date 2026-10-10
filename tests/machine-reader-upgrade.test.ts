import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {machineTool} from '../composition/machine-description.ts'
import {targetOf} from '../machine/control/step.ts'
import {buildComposition} from '../native/build.ts'

test('reader upgrade retains the exact accepted v2 contract while fresh preparations use root agents', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reader-upgrade-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  const expected = JSON.parse(await readFile(new URL('./fixtures/machine-reader-v2.json', import.meta.url), 'utf8'))
  const limits = {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 30000}
  const noNetwork: typeof fetch = async () => {throw new Error('No external work in this witness')}
  const sources: Parameters<typeof machineTool>[1] = {host: {platform: 'linux', architecture: 'x64', mode: 'local'},
    environment: new Map(), components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => 1000}
  await writeFile(join(directory, 'assembly.yaml'), 'capabilities: [get_machine]\npackages: []\npermissions: [get_machine]\nentry: null\nlimits: {calls: 16, steps: 64, concurrency: 1, timeout: 30000}\n')
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const program = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read the selected contract\nlanguage: javascript\ninput: {type: object}\ntools: [get_machine]\n---\nexport default (input, tools) => tools.get_machine(input)'}], 'read', [], ['get_machine'])
  let store = new MemoryStore()
  const original = await openAssembly(store, bytes, {bind: async machine => {
    const reader = machineTool(machine, sources, 2)
    assert.deepEqual(targetOf(reader), expected, 'Frozen Target captured from the installed predecessor')
    return [reader]
  }}, {}, noNetwork, runtime)
  const root = await original.machine.prepare(program, ['get_machine'])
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
    assert.equal(machine.installations.find(item => item.root === root)!.available, true)
    assert.notDeepEqual(machine.targets.find(target => target.id === 'get_machine'), expected)
    const before = await machine.invoke(root, 'read', {select: ['$.machine']}, limits)
    const old = await machine.run(before)
    assert.equal(old.status, 'completed')
    const oldValue = (old.content as any).values['$.machine']
    assert.equal(oldValue.observation.contract, 'machine-description-v2')
    assert.ok(oldValue.software.agents)
    assert.equal(oldValue.agents, undefined)
    assert.equal(oldValue.work, undefined)
    assert.deepEqual(machine.inspect(before).calls[0]!.target, expected)
    const fresh = await machine.prepare(program, ['get_machine'])
    assert.notEqual(fresh, root)
    const next = await machine.invoke(fresh, 'read', {select: ['$.machine', '$.machine.software.agents']}, limits)
    const current = await machine.run(next)
    assert.equal(current.status, 'completed')
    const value = (current.content as any).values['$.machine']
    assert.equal(value.observation.contract, 'machine-description-v3')
    assert.ok(value.agents && value.work)
    assert.equal(value.software.agents, undefined, 'No alias in the current contract')
    assert.match((current.content as any).unavailable['$.machine.software.agents'], /unavailable/)
    assert.deepEqual(machine.selections, selected, 'A new preparation cannot replace the saved selection')
  } finally {await host.close(); await upgraded.machine.close()}
})
