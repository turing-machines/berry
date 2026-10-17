import {GatewayClient, GatewayFailure, type GenerationProfile, type ChatSubmission, type CloudRefusal, type Replay, type OperationPage} from '@berry/cloud-client/gateway'
import {fitImages} from '../../adapters/models/images.ts'
import {ChatStream, readChatInput, readChatReasoning} from '@berry/cloud-client/chat'
import {GenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {readGeneration, type GenerationInput} from '../../machine/models/generation.ts'
import {readToolChoice} from '../../machine/models/tool-choice.ts'
import {validateValue, type ToolDefinition, type Schema} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {chatMessages, replayContinuation} from '../../adapters/models/chat.ts'
import {inputText, modelContent, outputInstructions, outputSchema, toolSchema} from '../../adapters/models/format.ts'
import {MediaType} from '../../utils/media-type.ts'
import {cloudSubmission, refusedSubmission} from '../../adapters/models/cloud-operation.ts'
import type {Dialect} from '../../adapters/models/dialect.ts'
import {completion} from './completion.ts'

type Prepared = Readonly<{serviceRevision: string; input: string; tools: readonly ToolDefinition[]; output?: Schema}>

// Cloud admits immutable inline images and text; routing, plugins and stream
// options belong to its supplier policy, not the request.
function userParts(value: Json, images: boolean): Json {
  const media = modelContent(value)
  if (!media) return inputText(value)
  return media.parts.map(part => {
    if ('text' in part) return {type: 'text', text: part.text}
    if (!images) throw new Error('This Cloud model accepts text input only')
    const mime = new MediaType(part.mediaType)
    if (!('raw' in part) || Object.keys(mime.parameters).length || !['image/png', 'image/jpeg', 'image/webp'].includes(mime.essence)) {
      throw new Error('Cloud requires immutable inline PNG, JPEG or WebP image bytes without MIME parameters; URLs and other media cannot be counted as the same retained input')
    }
    return {type: 'image_url', image_url: {url: mime.dataURL(part.raw), detail: 'auto'}}
  })
}

// A continuation replays only the assistant fields Cloud admits. The route
// that produced it may have returned more (refusal, annotations).
function continuation(message: Json): Json {
  if (!isObject(message) || message.role !== 'assistant') throw new Error('Cloud text continuation requires its original assistant message')
  const {role, content, tool_calls, reasoning, reasoning_details} = message
  return {role, content: content ?? null, ...(tool_calls === undefined ? {} : {tool_calls}),
    ...(reasoning == null ? {} : {reasoning}), ...(reasoning_details == null ? {} : {reasoning_details})}
}

/** The component's description of a supplier model, funded by the account's
 * Cloud profile: Cloud bounds apply and credits replace the local tariff. */
export function cloudGeneration(base: GenerationDescriptor, profile: GenerationProfile, source: string, observedAt: string): GenerationDescriptor {
  const context = Math.min(base.context_length, profile.contextTokens), output = Math.min(base.max_output_tokens, profile.outputTokens)
  const tools = base.tools && profile.tools, properties = base.settings.properties ?? {}
  const efforts = Array.isArray(properties.effort?.enum) ? properties.effort.enum.filter(effort => profile.reasoningEfforts?.includes(effort as never)) : []
  const {extra_body: _routing, stream_timeout: _timeout, effort, ...defaults} = base.defaults
  return {...base, version: profile.revision, input_modalities: base.input_modalities.filter(modality => modality === 'text' || modality === 'image'),
    context_length: context, max_output_tokens: output, tools, tool_choice: tools ? (base.tool_choice ?? ['auto']).filter(mode => mode === 'auto' || mode === 'none') : [],
    structured_output: base.structured_output && profile.structuredOutput,
    settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: output},
      ...(properties.temperature ? {temperature: properties.temperature} : {}), ...(efforts.length ? {effort: {enum: efforts}} : {})},
    required: ['max_output_tokens'], additionalProperties: false},
    defaults: {...defaults, max_output_tokens: Math.min(Number(defaults.max_output_tokens ?? 4096), output),
      ...(effort !== undefined && efforts.includes(effort) ? {effort} : {})},
    pricing: null, funding: 'account-quota', source, observed_at: observedAt}
}

/** OpenRouter Chat through Cloud. History owns requests and Ports; Cloud owns
 * dispatch and credits. The connection's dialect encodes tools and decodes text
 * exactly as on the user's own key. */
export class CloudGeneration extends GenerationResource {
  readonly definition: ToolDefinition = {name: 'generate', description: 'Generate one response through the retained Cloud operation, paid in account credits.',
    input: {type: 'object'}, output: {type: 'object'}}
  readonly #client: GatewayClient
  readonly #profile: GenerationProfile
  readonly #dialect: Dialect
  get #stream() {return this.#profile.profile === 'berry-cloud-chat-stream-v1'}
  constructor(descriptor: GenerationDescriptor, profile: GenerationProfile, client: GatewayClient, access: ModelAccess, dialect: Dialect) {
    super(descriptor, access)
    this.#profile = profile; this.#client = client; this.#dialect = dialect
  }
  override get admission(): Json {
    return {funding: 'account-credits', rates: this.#profile.rates, admission: 'estimated-credits-v1',
      inputTokens: this.#profile.contextTokens, outputTokens: this.#profile.outputTokens,
      recovery: 'Read the original Cloud operation; missing output never permits resubmission.'}
  }
  // Cloud bounds a complete request to 768 KiB, images included; each image
  // keeps room for the text beside it.
  admit(input: GenerationInput): Promise<GenerationInput> { return fitImages(input, {bytes: 393_216, edge: 1568}) }
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json {
    validateValue(settings, this.descriptor.settings)
    const max = settings.max_output_tokens
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > this.descriptor.max_output_tokens) throw new Error('Invalid Cloud output allowance')
    if (input.tools.length > 128 || input.tools.length && !this.descriptor.tools || input.output && !this.descriptor.structured_output) throw new Error('Unsupported Cloud generation capability')
    const choice = readToolChoice(input.toolChoice, input.tools)
    if (typeof choice !== 'string') throw new Error('Cloud supports auto and none tool choice only')
    const messages = chatMessages(input, outputInstructions(input.instructions, input.output && outputSchema(input.output)),
      value => userParts(value, this.descriptor.input_modalities.includes('image')), turn => {
      const original = turn.response.continuation
      if (contextChanged && isObject(original) && original.reasoning_details != null
        && (!Array.isArray(original.reasoning_details) || original.reasoning_details.some(detail =>
          !isObject(detail) || detail.type !== 'reasoning.text' || typeof detail.text !== 'string'
          || Object.keys(detail).some(key => !['type', 'text', 'format', 'index'].includes(key))))) {
        throw new Error('Context edit cannot replay Cloud reasoning under a changed prefix')
      }
      return continuation(replayContinuation(turn))
    // Chat carries tool results as text. Media a tool returned stays in its
    // retained result; the model reads that it was omitted.
    }).map(message => isObject(message) && message.role === 'tool' && Array.isArray(message.content) ? {...message, content: message.content
      .map(part => isObject(part) && part.type === 'text' && typeof part.text === 'string' ? part.text
        : 'Media omitted from model context: Cloud Chat delivers tool results as text. The original Tool result is retained.').join('\n')} : message)
    const body = {messages, max_tokens: max, stream: this.#stream,
      ...(settings.temperature === undefined ? {} : {temperature: settings.temperature}),
      ...(settings.effort === undefined ? {} : {reasoning: {effort: settings.effort}}),
      ...(input.tools.length ? {tools: input.tools.map(tool => {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error('Tool name is not supported by Cloud')
        return {type: 'function', function: {name: tool.name, description: tool.description, strict: false,
          parameters: this.#dialect.tool(toolSchema(tool), tool.input?.document !== undefined).schema}}
      }), ...(choice === 'auto' ? {} : {tool_choice: choice})} : {})}
    const source = JSON.stringify(body)
    if (messages.length > 512 || Buffer.byteLength(source) > 786432) throw new Error('Cloud generation requests allow at most 512 input items and 768 KiB of complete input, including images and tools; reduce the input before preparing another request')
    readChatInput(source, {stream: this.#stream, outputTokens: this.#profile.outputTokens,
      tools: this.#profile.tools, structuredOutput: this.#profile.structuredOutput, reasoningEfforts: this.#profile.reasoningEfforts})
    return immutable({serviceRevision: this.#profile.revision, input: source, tools: input.tools, ...(input.output === undefined ? {} : {output: input.output})})
  }
  #request(args: unknown, callId: string): {prepared: Prepared; submission: ChatSubmission} {
    const prepared = immutable(args) as Prepared
    if (!isObject(prepared) || !hasKeys(prepared, ['serviceRevision', 'input', 'tools'], ['output'])
      || prepared.serviceRevision !== this.#profile.revision || typeof prepared.input !== 'string' || !Array.isArray(prepared.tools)) throw new Error('Invalid retained Cloud model request')
    // The globally scoped machine call ID survives process loss. UUIDv8 carries
    // this deterministic mapping; no additional mutable execution index exists.
    return {prepared, submission: cloudSubmission(callId, prepared)}
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    if (this.#stream && !call.port) throw new Error('Streaming Cloud generation requires its admitted output Port')
    const {prepared, submission} = this.#request(args, call.id)
    const stream = this.#observe(call)
    // A lost POST acknowledgement permits only observation of this identity.
    let submissionStatus: number | undefined, refusal: CloudRefusal | undefined
    try {await this.#client.submit(submission, call.signal)} catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof GatewayFailure) {submissionStatus = error.status; refusal = error.refusal}
    }
    const submissionObservation = submissionStatus === undefined ? '' : ` Cloud submission returned HTTP ${submissionStatus}.`
    let replay: Replay
    try {replay = await this.#client.wait(submission, call.signal, undefined, stream?.observe)}
    catch {throw new Error(`Cloud operation observation is unavailable.${submissionObservation} The accepted call and possible charge remain unresolved; recovery only reads the original operation.`)}
    const result = this.#result(prepared, replay, stream?.decoder) ?? refusedSubmission(refusal, replay.state)
    if (!result) throw new Error(`Cloud operation observation is ${replay.state}.${submissionObservation} No valid complete model result was established. Preserve the original request and reconcile that operation; do not regenerate it.`)
    return result
  }
  async recover(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined> {
    const {prepared, submission} = this.#request(args, call.id)
    const stream = this.#observe(call)
    try {return this.#result(prepared, await this.#client.recover(submission, call.signal, stream?.observe), stream?.decoder)}
    catch {return undefined}
  }
  #observe(call: Parameters<Tool['execute']>[1]) {
    if (!this.#stream) return undefined
    const decoder = new ChatStream(), visible = this.#dialect.text()
    let format: string | undefined
    return {decoder, observe: async (page: OperationPage) => {
      for (const observation of page.observations) {
        if (observation.kind === 'transport' && typeof observation.detail.format === 'string') format = observation.detail.format
        if (observation.kind !== 'chunk' || format !== 'sse') continue
        const deltas = decoder.feed(Buffer.from(observation.bodyBase64, 'base64'))
        if (!deltas.length) continue
        call.signal.throwIfAborted()
        const text = deltas.map(delta => visible.write(delta.text)).join('')
        if (!text) continue
        // Batch publication at the original retained chunk boundary, rather than
        // writing History for every token. Journal boundaries survive reconnect;
        // native sequence bounds identify the same text on every replay.
        const sequence = deltas.length === 1 ? String(deltas[0]!.sequence) : `${deltas[0]!.sequence}-${deltas.at(-1)!.sequence}`
        await call.port?.emit({id: `${call.id}/chat/${sequence}`, kind: 'message', content: text})
      }
    }}
  }
  #result(request: Prepared, replay: Replay, stream?: ChatStream): ToolResult | undefined {
    if (replay.state === 'cancelled') return {isError: true, content: {error: 'Cloud cancelled this operation before dispatch.', receipt: replay.page as unknown as Json}}
    if (replay.state !== 'complete' || replay.format !== 'json' && !(this.#stream && replay.format === 'sse')) return undefined
    // Ordered observations retain the exact bytes once, independently of parsing
    // and the finite continuation. The last page also projects the receipt.
    const {observations: _pageObservations, ...receipt} = replay.page!
    const evidence = {receipt, providerId: replay.providerId, observations: replay.observations} as unknown as Json
    if (!replay.success) return {isError: true, content: {error: 'Cloud retained a complete supplier error. No replacement request was sent.', evidence}}
    let body: unknown
    if (this.#stream) {
      if (!stream?.finish() || stream.providerId !== replay.providerId) return undefined
      body = stream.terminal
    } else {
      try {body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(replay.body))} catch {return undefined}
    }
    if (!isObject(body) || body.id !== replay.providerId || typeof body.model !== 'string') return undefined
    try {
      const choice = Array.isArray(body.choices) && isObject(body.choices[0]) ? body.choices[0] : undefined
      readChatReasoning(isObject(choice?.message) ? choice.message : {})
      const {message, finishReason, representation, ...result} = completion(body as Record<string, Json>, request, this.#dialect, this.#dialect.text(), false)
      return {isError: false, content: readGeneration({...result, continuation: continuation(message),
        metadata: {model: body.model, finish_reason: finishReason, cloud: evidence, ...(representation ? {error: representation} : {})}}) as unknown as Json}
    } catch {return undefined}
  }
}
