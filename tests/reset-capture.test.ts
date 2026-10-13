import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {isObject} from '../utils/object.ts'
import {captureBinding, captureSources} from '../evals/fixtures/reset-capture.ts'

test('direct Tool preparations omit reader captures and retain unavailable predecessor evidence', async t => {
  const code = new JavaScript(), load = compositionLoader(new ModelCatalog([]), [captureBinding.id], code)
  const prior = await readFile(new URL('./fixtures/retained-code-interfaces.packed.bundle', import.meta.url))
  const machine = await compose(new MemoryStore(), [captureBinding], 1, {bundle: prior, load})
  t.after(async () => {await machine.close(); await code.close()})
  const original = machine.installations[0]!
  assert.equal(original.available, false)
  assert.equal(Buffer.compare(await machine.export(), prior), 0, 'Opening preserves exact original History and identities')
  const root = await machine.prepare(buildComposition(captureSources.map(source => source.path === 'worker.md' ? {...source, content: source.content.slice(0, source.content.indexOf('export default')) + 'export default (input, tools) => tools.read(input)'} : source), 'main', [], [captureBinding.id]), [captureBinding.id])
  assert.notEqual(root, original.root)
  const explicit = await machine.prepare(buildComposition(captureSources.map(source => source.path === 'worker.md'
    ? {...source, content: source.content.slice(0, source.content.indexOf('export default')).replace('tools: []', 'tools: [sample.read]')
      + 'export default (input, tools) => tools.read(input)'} : source), 'main', [], [captureBinding.id]), [captureBinding.id])
  const bundle = importBundle(await machine.export())
  const capture = async (prepared: string) => {
    const installation = machine.installations.find(item => item.root === prepared)!.installation
    const values = installation.bindings.flatMap(binding => bundle.memory.has(binding.version) ? [bundle.memory.get(binding.version)] : [])
    return values.filter(value => isObject(value) && value.implementation === 'routine-v1')
  }
  const old = await capture(original.root), current = await capture(root)
  assert.ok(old.some(value => isObject(value) && Array.isArray(value.routines)
    && value.routines.some(routine => isObject(routine) && Array.isArray(routine.codeInterfaces))))
  assert.ok(current.length)
  for (const value of current) {
    assert.ok(isObject(value) && Array.isArray(value.routines))
    for (const routine of value.routines) assert.ok(isObject(routine) && !Object.hasOwn(routine, 'codeInterfaces'))
  }
  await assert.rejects(async () => machine.invoke(original.root, 'main', 'Old source', {calls: 12, steps: 32, concurrency: 1, deadline: Date.now() + 10000}), /unavailable|no longer supported/i)
  for (const prepared of [root]) {
    const execution = await machine.invoke(prepared, 'main', 'Original permitted answer',
      {calls: 12, steps: 32, concurrency: 1, deadline: Date.now() + 10000})
    assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'Original permitted answer'})
  }
  const restored = await compose(new MemoryStore(), [captureBinding], 1, {bundle: await machine.export(), load})
  try {
    assert.equal(restored.installations.find(item => item.root === original.root)!.available, false)
    assert.equal(restored.installations.find(item => item.root === root)!.available, true)
    assert.deepEqual(restored.installations.map(item => item.root), machine.installations.map(item => item.root))
  } finally {await restored.close()}
  const changed = await compose(new MemoryStore(), [{...captureBinding, version: 'different-tool'}], 1,
    {bundle: await machine.export(), load})
  try {
    assert.equal(changed.installations.find(item => item.root === original.root)!.available, false)
    assert.equal(changed.installations.find(item => item.root === root)!.available, true, 'A new invocation can select the current granted Tool without rebuilding its program')
    assert.equal(changed.installations.find(item => item.root === explicit)!.available, false, 'An authored dependency still pins its exact contract')
    const execution = await changed.invoke(root, 'main', 'Current permitted answer',
      {calls: 12, steps: 32, concurrency: 1, deadline: Date.now() + 10000})
    assert.deepEqual(await changed.run(execution), {status: 'completed', content: 'Current permitted answer'})
  }
  finally {await changed.close()}
})
