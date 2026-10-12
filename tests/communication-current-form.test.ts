import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Communication} from '../composition/communication.ts'
import {retainDelegatedBindings, type DelegatedBindings} from '../composition/delegated-bindings.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {address, type Json} from '../machine/memory/value.ts'
import type {Schema} from '../machine/control/tool-definition.ts'
import {TestClock} from './helpers.ts'

test('an obsolete observation schema cannot select a second communication implementation', async t => {
  const runtime = new JavaScript(), configuration = {implementation: 'communication-v1', grants: [], configured: null}
  let communication!: Communication
  const machine = await compose(new MemoryStore(), async machine => {
    communication = new Communication(machine, new TestClock(), [])
    const binding = communication.bindings.find(binding => binding.id === "machine.execution.subscribe")!
    assert.ok('tool' in binding)
    const input = binding.tool.definition.input as {properties: Record<string, Schema>}
    const {settled: _settled, ...properties} = input.properties
    await machine.retain(configuration)
    return [{...binding, version: address(configuration), tool: {...binding.tool,
      definition: {...binding.tool.definition, input: {...input, properties}}}}]
  }, 1, {load: compositionLoader(new ModelCatalog([]), ["machine.execution.subscribe"], runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const root = await machine.prepare(buildComposition([{path: 'entry.md', content: "---\nname: entry\ndescription: Retained observer\nlanguage: javascript\ntools: [machine.execution.subscribe]\n---\nexport default () => null"}], 'entry', [], ["machine.execution.subscribe"]), ["machine.execution.subscribe"])
  const accepted = machine.installations.find(item => item.root === root)!.installation
  const create: (grants: readonly string[], captured?: Json) => DelegatedBindings = communication.delegated.bind(communication)
  const retained = await retainDelegatedBindings(machine, [], create)
  assert.equal(retained.size, 0)
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, accepted)
  assert.deepEqual(await machine.value(address(configuration)), configuration)
})
