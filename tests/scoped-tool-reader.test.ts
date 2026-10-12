import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stringify} from 'yaml'
import {JavaScript} from '../adapters/code/javascript.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {Binding} from '../machine/control/step.ts'
import {contentToolName} from '../native/content.ts'
import {targetOf} from '../machine/control/step.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {ToolLink} from '../native/links.ts'
import {executionPermissions} from '../machine/control/execution.ts'

const source = (name: string, tools: readonly ToolLink[], body: string) => ({path: name + '.md',
  content: `---\n${stringify({name, description: name, language: 'javascript', tools})}---\n${body}`})
const limits = () => ({calls: 24, steps: 72, concurrency: 2, deadline: Date.now() + 30000})

for (const imported of [false, true]) test(`source Tool selection bounds nested work and survives reopening: imported=${imported}`, async t => {
  const code = new JavaScript(), clock = new SystemClock()
  let reads = 0, writes = 0, store = new MemoryStore()
  const resources: Binding[] = [
    {id: 'files.read', version: '1', tool: {definition: {name: 'read', description: 'Read an inert witness'},
      execute: async () => ({isError: false, content: ++reads})}},
    {id: 'files.publish', version: '1', tool: {definition: {name: 'publish', description: 'Count actual publication'},
      execute: async () => ({isError: false, content: ++writes})}},
  ]
  const reader = source('reader', [{load_tool: {allow: ['files.read']}}], `export default async (input, tools) => {
    const accepted = await tools.load_tool({id: 'files.read'});
    const read = await tools[accepted.value.name]({});
    let refused;
    try {refused = await tools.load_tool({id: 'files.publish'});} catch (error) {refused = error.outcome.content;}
    let forged = false;
    try {await tools[input.publish]({}); forged = true;} catch (_) {}
    return {read, refused, forged};
  }`)
  const publisher = source('publisher', [{load_tool: {allow: ['files.publish']}}], `export default async (input, tools) => {
    const loaded = await tools.load_tool({id: 'files.publish'});
    return tools[loaded.value.name]({});
  }`)
  const parent = source('parent', ['reader', 'publisher'], `export default (input, tools) => input.mode === 'read' ? tools.reader(input) : tools.publisher(input);`)
  const library = buildComposition([reader, publisher], null, ['reader', 'publisher'])
  const bytes = imported ? buildComposition([parent], 'parent', [], [],
    [{name: 'reader', bundle: library, export: 'reader'}, {name: 'publisher', bundle: library, export: 'publisher'}])
    : buildComposition([parent, reader, publisher], 'parent')
  const open = () => compose(store, resources, 2, {clock, load: compositionLoader(new ModelCatalog([]), ['files.read', 'files.publish'], code)})
  let machine = await open()
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.prepare(bytes, ['files.read', 'files.publish'])
  const before = machine.installations.find(item => item.root === root)!.installation
  const publish = contentToolName(targetOf(resources[1]!))
  const run = async (mode: string) => {
    const id = await machine.invoke(root, 'parent', {mode, publish}, limits())
    return {id, outcome: await machine.run(id)}
  }
  const inspectRead = async () => {
    const result = await run('read')
    assert.equal(result.outcome.status, 'completed', JSON.stringify(result.outcome))
    const value = result.outcome.content as {read: number; refused: {error: string}; forged: boolean}
    assert.equal(value.read, reads)
    assert.match(value.refused.error, /outside the admitted workflow permissions/)
    assert.equal(value.forged, false, 'Knowing a sibling interface name cannot grant it')
    const child = machine.executions.filter(item => item.target.definition.name === 'reader').at(-1)!
    assert.ok(child, 'The witness must execute an ordinary nested reader')
    const view = machine.inspect(child.id)
    assert.ok(executionPermissions(view).includes('files.read'))
    assert.equal(executionPermissions(view).includes('files.publish'), false)
    assert.deepEqual(view.calls.filter(call => call.target?.id === 'files.publish').map(call => call.outcome?.status), ['failed'],
      'Control retains the denied forged proposal without invoking the resource')
  }
  await inspectRead()
  assert.equal(reads, 1)
  assert.equal(writes, 0)
  const published = await run('publish')
  assert.deepEqual(published.outcome, {status: 'completed', content: 1})
  assert.equal(writes, 1)
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open()
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, before)
  assert.deepEqual(machine.inspect(published.id).outcome, published.outcome)
  await inspectRead()
  assert.equal(reads, 2)
  assert.equal(writes, 1, 'Restoration and denied loading do not repeat publication')
})
