import assert from 'node:assert/strict'
import type {Json} from '../../machine/memory/value.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {GenerationInput, GenerationResult} from '../../machine/models/generation.ts'
import type {Logger} from '../../utils/log.ts'

const descriptor: GenerationDescriptor = {
  connection: 'model', version: '1', provider: 'controlled', id: 'documentation', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 10000, max_output_tokens: 1000, settings: {type: 'object', additionalProperties: false,
    properties: {max_output_tokens: {type: 'integer'}}}, defaults: {max_output_tokens: 500},
  pricing: null, source: 'Controlled late documentation', observed_at: '2026-10-12',
}


export async function documentRetention(nested: boolean, load: (path: string) => Promise<unknown>, log: Logger) {
  const {MemoryStore} = await load('adapters/stores/memory.ts') as typeof import('../../adapters/stores/memory.ts')
  const {compose} = await load('composition/compose.ts') as typeof import('../../composition/compose.ts')
  const {compositionLoader, loadComposition} = await load('composition/native.ts') as typeof import('../../composition/native.ts')
  const {Content} = await load('machine/content.ts') as typeof import('../../machine/content.ts')
  const {Memory, reference} = await load('machine/memory/memory.ts') as typeof import('../../machine/memory/memory.ts')
  const {address} = await load('machine/memory/value.ts') as typeof import('../../machine/memory/value.ts')
  const {importBundle} = await load('machine/memory/bundle.ts') as typeof import('../../machine/memory/bundle.ts')
  const {ModelCatalog} = await load('machine/models/catalog.ts') as typeof import('../../machine/models/catalog.ts')
  const {GenerationResource} = await load('machine/models/resource.ts') as typeof import('../../machine/models/resource.ts')
  const {buildComposition} = await load('native/build.ts') as typeof import('../../native/build.ts')
  const docs = new Memory(), child = docs.put({type: 'string'}), root = docs.put({components: {
    Button: {label: nested ? reference(child) : {type: 'string'}},
  }}), content = new Content(ref => docs.get(ref), root)
  let requests = 0, effects = 0
  class DocumentGeneration extends GenerationResource {
    constructor() {super(descriptor, {identity: 'controlled-model'})}
    readonly definition = {name: 'generate', description: 'Controlled document reader'}
    prepare(input: GenerationInput): Json {return input as Json}
    async execute(args: unknown) {
      const input = args as GenerationInput
      const result: GenerationResult = requests++ === 0
        ? {status: 'tool_calls', text: '', calls: [{id: 'read-guide', name: 'load', args: {from: root}}], continuation: null, usage: null, metadata: null}
        : {status: 'completed', text: 'Catalog read', calls: [], continuation: null, usage: null, metadata: null}
      if (requests === 2) {
        const receipt = input.turns.flatMap(turn => turn.results).find(result => result.id === 'read-guide')!
        assert.equal(receipt.outcome.status, 'completed')
        assert.deepEqual(receipt.outcome.content, {address: root, value: docs.get(root), retain: true})
      }
      return {isError: false, content: result}
    }
  }
  const catalog = new ModelCatalog([new DocumentGeneration()])
  const documentTool = {id: 'show', version: '1', tool: {definition: {name: 'show', description: 'Catalog: ' + root}, content,
    execute: async () => {effects++; return {isError: false, content: null}}}}
  const loader = compositionLoader(catalog, ['model', 'show'])
  const machine = await compose(new MemoryStore(), catalog.bindings, 2, {load: loader, log})
  try {
    // The UI owner can supply its catalog after compose's startup admission.
    // No separate History admission may be necessary for an ordinary preparation.
    machine.supply([documentTool])
    const bytes = buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Read documentation\nmodel:\n  select:\n    operation: generation\ntools: [load, show]\n---\nRead the installed catalog.'}], 'main', [], ['show'])
    const prepared = await machine.prepare(bytes, ['model', 'show'])
    const id = await machine.invoke(prepared, 'main', 'Read catalog', {calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000})
    assert.deepEqual(await machine.run(id), {status: 'completed', content: 'Catalog read'})
    assert.equal(effects, 0)
    assert.equal(requests, 2)
    assert.deepEqual(await machine.value(root), docs.get(root))
    if (nested) assert.deepEqual(await machine.value(child), docs.get(child))
    const bundle = importBundle(await machine.export())
    assert.deepEqual(bundle.memory.get(root), docs.get(root))
    // Capturing the missing document does not change existing Targets, grants,
    // or the accepted preparation's identity when its original reader reopens.
    const source = importBundle(bytes)
    const original = loadComposition(ref => source.memory.get(ref), source.root, catalog, [documentTool], ['model', 'show'])
    const oldCaptures = new Map(original.captures!.filter(value => ![root, child].includes(address(value))).map(value => [address(value), value]))
    const restored = loadComposition(ref => source.memory.get(ref), source.root, catalog, [documentTool], ['model', 'show'], undefined, true, new Map(), oldCaptures)
    assert.deepEqual(restored.exports, original.exports)
    assert.ok(restored.captures!.some(value => address(value) === root))
    return {nested, requests, effects, document: root, execution: id, retained: true, restored: true}
  } finally {await machine.close()}
}
