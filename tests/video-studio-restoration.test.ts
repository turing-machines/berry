import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {compose} from '../composition/compose.ts'
import {loadComposition} from '../composition/native.ts'
import {contextTool} from '../composition/context.ts'
import {machineTool} from '../composition/machine-description.ts'
import {userProfileTool} from '../composition/user-profile.ts'
import {instanceTools} from '../composition/instance.ts'
import {buildComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Binding} from '../machine/control/step.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import {contentToolName} from '../native/content.ts'

for (const mode of ['continue', 'denied-production', 'denied-loading'])
test(`Video Studio separates exact restoration from generation: ${mode}`, {timeout: 45000}, async t => {
  const sources = await Promise.all(['conversation', 'studio_request', 'restore_project'].map(async name => ({path: name + '.md',
    content: await readFile(new URL('../bundles/video-studio/' + name + '.md', import.meta.url), 'utf8')})))
  sources.push({path: 'environment.md', content: await readFile(new URL('../bundles/environment/machine_environment.md', import.meta.url), 'utf8')})
  sources.push({path: 'ui-conversation.md', content: await readFile(new URL('../bundles/ui/conversation.md', import.meta.url), 'utf8')})
  sources.push({path: 'user-profile.md', content: await readFile(new URL('../bundles/environment/user_profile.md', import.meta.url), 'utf8')})
  const selected: string[] = [], requests: GenerationInput[] = [], effects: string[] = []
  const reply = (text = 'Done'): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})
  const invoke = (name: string): GenerationResult => ({...reply(''), status: 'tool_calls', calls: [{id: 'wire-' + requests.length, name, args: {}}]})
  const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'controlled', id: 'restoration', operation: 'generation',
    interaction: 'stream', input_modalities: ['text', 'image'], output_modalities: ['text'], tools: true, structured_output: true,
    tool_choice: ['auto', 'none', 'allowed_tools'], context_length: 100000, max_output_tokens: 4096,
    port: {input: false, output: true, limits: {messages: 128, bytes: 65536, pending: 1}},
    settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
    defaults: {max_output_tokens: 4096}, pricing: null, source: 'Controlled original-message witness', observed_at: '2026-10-11'}
  const catalog = new ModelCatalog(['primary', 'restricted'].map(id => new ControlledGeneration({...descriptor, connection: id, id,
    tool_choice: id === 'primary' ? ['auto', 'none'] : ['auto', 'none', 'allowed_tools']}, {
    definition: {name: 'generate', description: 'Controlled response including an unauthorized proposal'}, prepare: input => input,
    async execute(value) {
      const input = value as GenerationInput; requests.push(input); selected.push(id)
      const result = requests.length === 1 ? invoke('restore_project')
        : requests.length === 2 && mode !== 'continue' ? invoke(mode === 'denied-loading' ? 'load_tool' : 'video_studio')
        : input.messages?.at(-1)?.content === 'Now continue my saved film.' ? invoke('video_studio') : reply()
      return {isError: false, content: result}
    },
  })), ['primary', 'restricted'])
  const machine = await compose(new MemoryStore(), machine => {
    const bindings: Binding[] = [...instanceTools(machine), contextTool({atCall: id => machine.queries.atCall(id),
      value: ref => machine.value(ref), describeState: view => machine.describeState(view)}),
      machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
        components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => Date.now()}),
      userProfileTool(async () => ({name: 'Person', email: 'person@example.test'})),
      ...['plan_film', 'video_studio', 'replace_pending_image', 'inspect_project', 'files.read', 'revise_shot', 'open_review'].map(name => ({
        id: name, version: 'controlled', tool: {definition: {name, description: 'Observed effect'}, execute: async () => {
          effects.push(name); return {isError: false, content: {observed: name}}
        }},
      }))]
    const grants = [...catalog.bindings, ...bindings].map(binding => binding.id).concat('restore_project', 'studio_request')
    const graph = importBundle(buildComposition(sources, 'studio', [], grants))
    return loadComposition(ref => graph.memory.get(ref), graph.root, catalog, bindings, grants, evaluator, false).bindings
  }, 4)
  t.after(() => machine.close())
  const id = await machine.start('studio', undefined, machine.targets.map(target => target.id),
    {calls: 120, steps: 480, concurrency: 4, deadline: Date.now() + 40000})
  const running = machine.run(id).catch(error => {if (!String(error).includes('closed')) throw error})
  t.after(async () => {await machine.close(); await running})
  const until = async (condition: () => boolean) => {
    const deadline = Date.now() + 30000
    while (!condition()) {assert.ok(Date.now() < deadline, JSON.stringify(machine.inspect(id).outcome)); await new Promise(resolve => setTimeout(resolve, 10))}
  }
  await until(() => machine.inspect(id).waitingInput)
  // operation is after a large original project: the bounded configuration
  // preview cannot authorize this decision. Only machine.context.read has the full input.
  const project = {format: 'video-studio/2', brief: 'Preserve every original detail. '.repeat(1200), seconds: 6, visualMode: 'text_to_video',
    plan: {title: 'Original', style: 'Night', character: 'Light', music: 'Instrumental', shots: [{seconds: 6, image: 'Street', motion: 'Pan', caption: 'Night'}]},
    shots: [], edits: [], reviews: []}
  const document = {project, source: 'Original retained history', operation: 'restore_project'}
  const content = mode === 'continue' ? JSON.stringify(document) : mode === 'denied-loading' ? {parts: [{text: JSON.stringify(document)}]} : document
  await machine.send(id, {id: 'restore-input', content})
  await until(() => mode === 'continue' ? requests.length === 2 && machine.inspect(id).waitingInput : !!machine.inspect(id).outcome)
  const calls = (await machine.details(id)).calls
  assert.deepEqual((calls.find(call => call.target?.definition.name === 'restore_project')!.outcome!.content as any).project, project)
  assert.deepEqual(effects, [])
  assert.ok(selected.every(id => id === 'restricted'), 'Restoration selects the mask-capable role before generation')
  for (const request of requests) {
    assert.deepEqual(request.toolChoice, {type: 'allowed_tools', tools: [contentToolName(machine.targets.find(target => target.id === 'machine.catalog.read')!), 'inspect_project',
      contentToolName(machine.targets.find(target => target.id === 'files.read')!), 'restore_project', 'open_review']})
    assert.ok(request.tools.some(tool => tool.name === 'video_studio'), 'The original definitions remain present')
  }
  if (mode !== 'continue') {
    assert.equal(machine.inspect(id).outcome?.status, 'failed')
    assert.match(String((await machine.details(id)).outcome?.content), mode === 'denied-loading' ? /not offered/ : /not allowed/)
    return
  }
  await machine.send(id, {id: 'create-input', content: 'Now continue my saved film.'})
  await until(() => effects.length === 1 && machine.inspect(id).waitingInput)
  assert.deepEqual(effects, ['video_studio'])
  assert.equal(selected[2], 'primary', 'A new creative request returns to the primary model')
  assert.equal(requests[2]!.toolChoice, undefined, 'A new creative request starts from the declared defaults')
})
