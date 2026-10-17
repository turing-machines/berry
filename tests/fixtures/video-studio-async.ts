import {readFile} from 'node:fs/promises'
import {compose} from '../../composition/compose.ts'
import {loadComposition} from '../../composition/native.ts'
import {instanceTools} from '../../composition/instance.ts'
import {contextTool} from '../../composition/context.ts'
import {buildComposition} from '../../native/build.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {userProfileTool} from '../../composition/user-profile.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {evaluator} from '../../adapters/code/evaluate.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../../machine/models/generation.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Json} from '../../machine/memory/value.ts'
import {ControlledGeneration} from './model-resource.ts'
import {hostAgentLoader, installHostAgent} from './host-agent.ts'

// Actual authored conversation and production/revision routines. A controlled
// media boundary stays blocked until another conversation message releases it.
export async function videoStudioAsyncFixture(fail = false) {
  const sources = await Promise.all(['conversation', 'studio_request', 'main', 'revise_shot', 'project', 'inspect_edit'].map(name =>
    readFile(new URL('../../bundles/video-studio/' + name + '.md', import.meta.url), 'utf8')))
  sources.push(await readFile(new URL('../../bundles/environment/machine_environment.md', import.meta.url), 'utf8'))
  sources.push(await readFile(new URL('../../bundles/ui/conversation.md', import.meta.url), 'utf8'))
  sources.push(await readFile(new URL('../../bundles/environment/user_profile.md', import.meta.url), 'utf8'))
  const requests: GenerationInput[] = [], media: string[] = [], notifications: unknown[] = []
  const gates: ReturnType<typeof Promise.withResolvers<void>>[] = []
  let reviews = 0, rendering = 0
  const plan = {title: 'Async film', style: 'City', character: 'Light', music: 'Instrumental',
    shots: [{seconds: 6, image: 'City at night', motion: 'Pan', caption: 'Город'}]}
  const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})
  const invoke = (name: string, args: Json): GenerationResult => ({...answer(''), status: 'tool_calls', calls: [{id: 'wire-' + requests.length, name, args}]})
  const model: Generation = {
    definition: {name: 'generate', description: 'Controlled conversational witness'}, prepare: input => input,
    async execute(value) {
      const input = value as GenerationInput
      requests.push(input)
      const message = input.messages?.at(-1)?.content
      let result: GenerationResult
      if (!input.turns.length) result = invoke('video_studio', {brief: 'Сделай клип', plan, durationSeconds: 6, visualMode: 'text_to_video'})
      else if (message === 'Измени первую сцену') result = invoke('revise_shot', {index: 0, instruction: 'Больше света'})
      else if (message === 'Статус?') result = invoke('inspect_project', {})
      else if (message === 'Продолжай') {gates.at(-1)!.resolve(); result = answer('Продолжаю отвечать в чате.')}
      else if (input.notifications?.length) {
        notifications.push(...input.notifications)
        result = answer('Фоновая работа завершилась: ' + input.notifications[0]!.outcome.status)
      } else if (input.turns.at(-1)?.response.calls[0]?.name === 'inspect_project') result = answer('Чат отвечает, пока сцена ещё создаётся.')
      else result = answer('Работа запущена в фоне.')
      return {isError: false, content: result}
    },
  }
  const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'controlled', id: 'video-chat', operation: 'generation',
    interaction: 'stream', input_modalities: ['text', 'image'], output_modalities: ['text'], tools: true, structured_output: true,
    tool_choice: ['auto', 'none', 'allowed_tools'],
    port: {input: false, output: true, limits: {messages: 128, bytes: 65536, pending: 1}},
    context_length: 100000, max_output_tokens: 4096, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
    defaults: {max_output_tokens: 4096}, pricing: null, source: 'Controlled async witness', observed_at: '2026-10-09'}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model)])
  const machine = await compose(new MemoryStore(), machine => {
    const tool = (id: string, run: (input: any, signal: AbortSignal) => any): Binding => ({id, version: 'controlled',
      tool: {definition: {name: id, description: 'Controlled video witness'}, execute: async (input, call) => ({isError: false, content: await run(input, call.signal)})}})
    const asset = async (kind: string) => ({assets: [{file: {$ref: await machine.retain(kind + media.length)}}]})
    const bindings = [machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
      components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => Date.now()}),
      userProfileTool(async () => ({name: 'Person', email: 'person@example.test'})),
      ...instanceTools(machine), contextTool({atCall: machine.queries.atCall.bind(machine.queries),
      value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)}),
      tool('higgsfield_clip', () => {throw Error('Unexpected video provider change')}),
      tool('higgsfield_preflight', () => {throw Error('Unexpected provider preflight')}),
      tool('plan_film', () => plan), tool('restore_project', () => {throw Error('Unexpected restore')}),
      tool('replace_pending_image', () => {throw Error('Unexpected replacement')}), tool('open_review', () => ({})),
      tool('video.music', () => {media.push('music'); return asset('music')}), tool('prepare_image', () => {throw Error('Unexpected image selection')}), tool('generate_image', () => {throw Error('Unexpected image')}),
      tool('video.collect', () => {throw Error('Unexpected collection')}),
      tool('video.clip', async (_, signal) => {
        media.push('clip')
        const gate = Promise.withResolvers<void>(); gates.push(gate)
        const abort = () => gate.reject(signal.reason)
        signal.addEventListener('abort', abort, {once: true})
        try {await gate.promise; if (fail) throw Error('Original uncertain transport'); return await asset('clip')}
        finally {signal.removeEventListener('abort', abort)}
      }),
      tool('video.probe', () => ({streams: [{codec_type: 'audio'}], format: {duration: '10'}})),
      tool('video.render', async () => ({file: {$ref: await machine.retain('edit-' + ++rendering)}, contact: {$ref: await machine.retain('contact')}, seconds: 6, samples: []})),
      tool('files.read', input => input.length ? {data: 'AQ=='} : {bytes: 1}),
      tool('review_film', () => {reviews++; return {verdict: 'accept', replace: -1, observations: 'Controlled', instruction: ''}})]
    const grants = [...catalog.bindings, ...bindings].map(item => item.id).concat('studio_request', 'video_studio', 'revise_shot', 'inspect_project', 'inspect_edit')
    const {memory, root} = importBundle(buildComposition(sources.map((content, index) => ({path: index + '.md', content})), 'studio', [], grants))
    return loadComposition(ref => memory.get(ref), root, catalog, bindings, grants, evaluator, false).bindings
  }, 4, {load: hostAgentLoader})
  const permissions = machine.targets.map(target => target.id)
  const entry = {target: 'studio', permissions, conversation: true as const}
  await installHostAgent(machine, entry)
  return {machine, entry, requests, media, gates, notifications, get reviews() {return reviews},
    close: () => machine.close()}
}
