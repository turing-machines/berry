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
  const original = await agents.settings(id)
  assert.deepEqual(original.choices[0]!.delegation?.permissions, ['files.read'])
  assert.deepEqual(original.choices[0]!.selected?.delegation, original.choices[0]!.delegation)
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  delegation = ['files.read', 'files.publish']
  machine = await open(); agents = new Agents(machine, configuration, clock)
  const before = address(machine.selections), settings = await agents.settings(id), choice = settings.choices.find(item => item.id === 'broker')!
  assert.deepEqual(choice.delegation?.permissions, ['files.read', 'files.publish'], 'Discovery describes the current proposal')
  assert.deepEqual(choice.selected?.delegation?.permissions, ['files.read'], 'Saved authority comes from its original preparation')
  assert.deepEqual(choice.applied?.delegation?.permissions, ['files.read'], 'Applied authority comes from its original execution preparation')
  assert.equal(choice.selected?.version, choice.applied?.version, 'A stable implementation version cannot conceal changed delegation')
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, accepted)
  assert.equal(address(machine.selections), before)
  assert.equal(effects, 0)
})
