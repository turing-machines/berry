import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Agents} from '../machine/agents.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {address} from '../machine/memory/value.ts'
import {openingDeclaration} from '../machine/installations.ts'

test('permission inspection distinguishes the current broker choice from accepted conversation authority', async t => {
  const code = new JavaScript(), clock = new SystemClock()
  let store = new MemoryStore(), delegation = ['files.read'], effects = 0
  const open = () => compose(store, [{id: 'broker', version: 'stable-implementation', tool: {
    definition: {name: 'broker', description: 'Independently admit bounded work'},
    delegation: {permissions: delegation, defaults: []},
    execute: async () => {effects++; return {isError: false, content: null}},
  }}], 1, {clock, load: compositionLoader(new ModelCatalog([]), ['broker'], code)})
  const configuration = {limits: {calls: 4, steps: 12, concurrency: 1, timeout: 30000}}
  let machine = await open(), agents = new Agents(machine, configuration, clock)
  t.after(async () => {await machine.close(); await code.close()})
  const bytes = packageBundle(buildComposition([{path: 'work.md', content: '---\nname: work\ndescription: Retained authority\nlanguage: javascript\ntools: [broker]\n---\nexport default () => "ready"'}], 'work', [], ['broker']),
    {name: 'test/authority-inspection', version: '1'}, {work: {entry: 'work', title: 'Work', description: 'Inspect accepted authority'}})
  const root = await machine.prepare(bytes, ['broker'])
  await machine.selectInstallation('work', 0, root)
  const id = await agents.start(agents.list()[0]!.id, undefined, 'authority-inspection')
  await machine.run(id)
  const accepted = machine.installations.find(item => item.root === root)!.installation
  const proposal = async () => (await machine.inspectBundle(accepted.package!.$ref)).permissions.find(item => item.id === 'broker')!
  const saved = () => machine.installations.find(item => item.root === root)!.installation.bindings.find(target => target.id === 'broker')!
  assert.deepEqual((await proposal()).delegation?.permissions, ['files.read'])
  assert.deepEqual(saved().delegation, (await proposal()).delegation)
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  delegation = ['files.read', 'files.publish']
  machine = await open(); agents = new Agents(machine, configuration, clock)
  const before = address(machine.selections)
  assert.deepEqual((await proposal()).delegation?.permissions, ['files.read', 'files.publish'], 'Discovery describes the current proposal')
  assert.deepEqual(saved().delegation?.permissions, ['files.read'], 'Saved authority comes from its original preparation')
  assert.equal(openingDeclaration(machine.installations, machine.executionOrigin(id)!)!.prepared.root, root, 'Applied authority comes from its original execution preparation')
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, accepted)
  assert.equal(address(machine.selections), before)
  assert.equal(effects, 0)
})
