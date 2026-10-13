import {resolve, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {writeFile} from 'node:fs/promises'
import type {Binding} from '../../machine/control/step.ts'

export const captureSources = [
  {path: 'main.md', content: '---\nname: main\ndescription: Capture witness\nlanguage: javascript\ntools: [worker]\n---\nexport default (input, tools) => tools.worker(input)'},
  {path: 'worker.md', content: '---\nname: worker\ndescription: Original worker\nlanguage: javascript\ntools: []\n---\nexport default async (input, tools) => {const loaded = await tools.load_tool({id: "sample.read"}); return tools[loaded.value.name](input)}'},
]
export const captureBinding: Binding = {id: 'sample.read', version: 'capture-read-v1', tool: {
  definition: {name: 'read', description: 'Original permitted read', input: {type: 'string'}, output: {type: 'string'}},
  execute: async args => ({isError: false, content: args as string}),
}}

// Generate a real predecessor preparation using its immutable source. Only a
// fresh MemoryStore and an inert local Tool participate; no user machine or model.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [source, output, ...extra] = process.argv.slice(2)
  if (!source || !output || extra.length) throw Error('Usage: reset-capture.ts <immutable-source> <new-fixture.bundle>')
  const load = (name: string) => import(pathToFileURL(join(resolve(source), name)).href)
  const [{compose}, {compositionLoader}, {MemoryStore}, {JavaScript}, {ModelCatalog}, {buildComposition}] = await Promise.all([
    'composition/compose.ts', 'composition/native.ts', 'adapters/stores/memory.ts', 'adapters/code/javascript.ts',
    'machine/models/catalog.ts', 'native/build.ts'].map(load))
  const code = new JavaScript()
  const machine = await compose(new MemoryStore(), [captureBinding], 1, {load: compositionLoader(new ModelCatalog([]), [captureBinding.id], code)})
  try {
    await machine.prepare(buildComposition(captureSources, 'main'), [captureBinding.id])
    await writeFile(output, await machine.export(), {flag: 'wx'})
  } finally {await machine.close(); await code.close()}
}
