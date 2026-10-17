import {schemaDocument} from '../../machine/control/tool-definition.ts'
import {OpenAIRealtimeWS} from 'openai/realtime/ws'
import type {RealtimeClientEvent, RealtimeSessionCreateRequest} from 'openai/resources/realtime/realtime'
import {ModelSessionResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {ModelSessionDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelSessionInput, ModelSessionCommand, ModelSession} from '../../machine/models/session.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {ToolResult} from '../../machine/control/tool.ts'
import {validateInput, validateValue, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import {address, encode, immutable, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {readGeneration, type GenerationResult} from '../../machine/models/generation.ts'

const request: ToolDefinition = immutable({name: 'open_model_session',
  description: 'Open a bounded text model session. It produces no response until an admitted respond command arrives through its Port. Send input text or complete tool results. Only the caller executes tools. Close joins transport cleanup; loss cannot be resumed or replayed.',
  input: {type: 'object', properties: {instructions: {type: 'string'},
    tools: {type: 'array', maxItems: 16, items: {type: 'object'}}, max_output_tokens: {type: 'integer', minimum: 1, maximum: 4096}},
    required: ['instructions', 'tools', 'max_output_tokens'], additionalProperties: false}})
type Prepared = Readonly<{instructions: string; tools: readonly ToolDefinition[]; max_output_tokens: number}>

export class OpenAIRealtimeResource extends ModelSessionResource {
  static readonly endpoint = 'https://api.openai.com/v1'
  readonly definition = request
  readonly #key: string
  readonly #endpoint: string
  readonly #ca: string | undefined
  constructor(descriptor: ModelSessionDescriptor, key: string, clock: Clock, access: ModelAccess, endpoint = OpenAIRealtimeResource.endpoint, ca?: string) {
    super(descriptor, access, clock)
    this.#key = key
    this.#endpoint = endpoint
    this.#ca = ca
  }
  prepare(input: ModelSessionInput, settings: Readonly<Record<string, Json>>): Json {
    validateValue(settings, this.descriptor.settings)
    const prepared = immutable({...input, max_output_tokens: settings.max_output_tokens!})
    this.#read(prepared)
    return prepared
  }
  #read(value: unknown): Prepared {
    validateInput(this.definition, value)
    const prepared = value as Prepared
    if (prepared.instructions.length > 16384 || Buffer.byteLength(encode(prepared)) > 32768 || new Set(prepared.tools.map(tool => tool.name)).size !== prepared.tools.length)
      throw new Error('Session preparation exceeds its byte allowance or repeats a tool name')
    for (const tool of prepared.tools) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) || typeof tool.description !== 'string'
        || tool.input && tool.input.type !== 'object') throw new Error('Realtime tools require distinct function names and object argument schemas')
    }
    return prepared
  }
  async open(args: unknown, signal: AbortSignal): Promise<ModelSession> {
    signal.throwIfAborted()
    const prepared = this.#read(args)
    const socket = new OpenAIRealtimeWS({model: this.descriptor.id,
      options: {maxPayload: 262144, perMessageDeflate: false, handshakeTimeout: 10000, followRedirects: false,
        ...(this.#ca === undefined ? {} : {ca: this.#ca})}},
    {apiKey: this.#key, baseURL: this.#endpoint})
    const use = new RealtimeUse(socket, prepared, this.descriptor.id, this.clock, signal)
    try {await use.open(); return use}
    catch (error) {await use.close(); throw error}
  }
}

// This object owns exactly one SDK connection. It has no machine, tool executor,
// credentials registry, reconnection policy or independent retained history.
class RealtimeUse implements ModelSession {
  readonly #socket: OpenAIRealtimeWS
  readonly #prepared: Prepared
  readonly #model: string
  readonly #clock: Clock
  readonly #signal: AbortSignal
  readonly #ready = Promise.withResolvers<Json>()
  readonly #closed = Promise.withResolvers<void>()
  readonly #completed = new Map<string, string>()
  readonly #abort: () => void
  #observation: Json = null
  #pending: {result: ReturnType<typeof Promise.withResolvers<ToolResult>>; id?: string} | undefined
  #tools: readonly string[] = []
  #events = 0
  #bytes = 0
  #failure: Error | undefined
  #closing: Promise<Json> | undefined
  #ended = false

  constructor(socket: OpenAIRealtimeWS, prepared: Prepared, model: string, clock: Clock, signal: AbortSignal) {
    this.#socket = socket
    this.#prepared = prepared
    this.#model = model
    this.#clock = clock
    this.#signal = signal
    this.#abort = () => this.#fail('Model session cancelled; unfinished response usage is unknown')
    void this.#ready.promise.catch(() => {})
    socket.on('error', () => this.#fail('Realtime provider or transport error; no automatic retry'))
    socket.on('event', event => {
      try {this.#event(event as unknown as Json)}
      catch {this.#fail('Realtime event violates the admitted session profile; no automatic retry')}
    })
    socket.socket.on('close', () => {
      this.#ended = true
      this.#closed.resolve()
      this.#signal.removeEventListener('abort', this.#abort)
      if (!this.#closing) this.#fail('Realtime connection lost; unfinished response usage is unknown')
    })
    socket.socket.on('open', () => {
      if (this.#failure || signal.aborted) return
      this.#send({type: 'session.update', session: this.#configuration()})
    })
    signal.addEventListener('abort', this.#abort, {once: true})
    if (signal.aborted) this.#abort()
  }
  get ready(): Json {return this.#observation}
  get closed(): Promise<void> {return this.#closed.promise}
  async open(): Promise<void> {this.#observation = await this.#bounded(this.#ready.promise, 10000)}
  #configuration(): RealtimeSessionCreateRequest {
    return {type: 'realtime', model: this.#model, instructions: this.#prepared.instructions,
      output_modalities: ['text'], audio: {input: {turn_detection: null}},
      max_output_tokens: this.#prepared.max_output_tokens, truncation: 'disabled', tracing: null,
      tool_choice: this.#prepared.tools.length ? 'auto' : 'none',
      tools: this.#prepared.tools.map(tool => ({type: 'function', name: tool.name, description: tool.description,
        parameters: (tool.input ? schemaDocument(tool.input) : {type: 'object', properties: {}, additionalProperties: false}) as Record<string, unknown>}))}
  }
  async respond(command: ModelSessionCommand, signal: AbortSignal): Promise<ToolResult> {
    if ('audio' in command) throw new Error('This OpenAI profile accepts only text and tool results')
    signal.throwIfAborted()
    if (this.#failure) throw this.#failure
    if (this.#ended || this.#closing || this.#pending || this.#observation === null) throw new Error('Realtime session is not ready for a response')
    if ('input' in command ? this.#tools.length > 0
      : command.results.length !== this.#tools.length || command.results.some(result => !this.#tools.includes(result.id)))
      throw new Error('Response input must satisfy the exact pending function calls')
    const pending = {result: Promise.withResolvers<ToolResult>()}
    this.#pending = pending
    if ('input' in command) this.#send({type: 'conversation.item.create', item: {type: 'message', role: 'user', content: [{type: 'input_text', text: command.input}]}})
    else for (const result of command.results) this.#send({type: 'conversation.item.create', item: {type: 'function_call_output', call_id: result.id, output: encode(result.output)}})
    this.#tools = []
    this.#send({type: 'response.create'})
    return this.#bounded(pending.result.promise, 45000)
  }
  #event(value: Json): void {
    if (this.#failure || this.#closing) return
    this.#bytes += Buffer.byteLength(encode(value))
    if (++this.#events > 4096 || this.#bytes > 4194304 || !isObject(value)) throw new Error('Session event allowance exceeded')
    const event = value as Record<string, Json>
    if (event.type === 'session.updated') {
      if (this.#observation !== null || !isObject(event.session)) throw new Error('Unexpected session update')
      const actual = event.session as Record<string, Json>, expected = this.#configuration()
      if (!isObject(actual.audio) || !isObject(actual.audio.input) || actual.audio.input.turn_detection !== null
        || actual.model !== this.#model || actual.instructions !== expected.instructions || actual.max_output_tokens !== expected.max_output_tokens
        || actual.truncation !== 'disabled' || actual.tool_choice !== expected.tool_choice
        || encode(actual.output_modalities) !== encode(['text']) || address(actual.tools) !== address(expected.tools)) throw new Error('Session configuration was not acknowledged')
      this.#observation = immutable(actual)
      this.#ready.resolve(this.#observation)
    } else if (event.type === 'response.created') {
      if (!this.#pending || this.#pending.id || !isObject(event.response) || typeof event.response.id !== 'string'
        || this.#completed.has(event.response.id)) throw new Error('Response has no admitted command')
      this.#pending.id = event.response.id
    } else if (event.type === 'response.done') {
      if (!isObject(event.response) || typeof event.response.id !== 'string') throw new Error('Missing response identity')
      const response = event.response as Record<string, Json>, id = String(response.id), digest = address(response)
      if (this.#completed.has(id)) {
        if (this.#completed.get(id) !== digest) throw new Error('Contradictory repeated response')
        return
      }
      const pending = this.#pending
      if (!pending || pending.id !== id) throw new Error('Completion has no admitted response')
      let result: ToolResult
      try {result = responseResult(response)}
      catch {result = {isError: true, content: {error: 'Completed response contains unsupported or invalid output',
        usage: textUsage(response.usage), metadata: {response: immutable(response)}}}}
      this.#completed.set(id, digest)
      if (this.#completed.size > 64) throw new Error('Session response allowance exceeded')
      this.#pending = undefined
      this.#tools = result.isError ? [] : readGeneration(result.content).calls.map(call => call.id)
      pending.result.resolve(result)
    } else if (typeof event.type === 'string' && (event.type.startsWith('input_audio_buffer.') || event.type.startsWith('response.output_audio.'))) {
      throw new Error('Audio is outside the admitted text session')
    }
  }
  #send(event: RealtimeClientEvent): void {
    if (this.#failure) return
    if (this.#socket.socket.bufferedAmount > 131072) {this.#fail('Realtime output queue allowance exceeded'); return}
    this.#socket.send(event)
  }
  #fail(message: string): void {
    if (this.#failure) return
    this.#failure = new Error(message)
    this.#ready.reject(this.#failure)
    this.#pending?.result.reject(this.#failure)
    this.#socket.socket.terminate()
  }
  async #bounded<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
    const stop = new AbortController()
    const timer = this.#clock.wait(milliseconds, stop.signal).then(() => {
      this.#fail('Realtime observation deadline exceeded; unfinished response usage is unknown')
      throw this.#failure
    })
    try {return await Promise.race([operation, timer])}
    finally {stop.abort(); await timer.catch(() => {})}
  }
  close(): Promise<Json> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.#signal.removeEventListener('abort', this.#abort)
      if (!this.#ended) {
        this.#socket.close()
        const stop = new AbortController()
        const timer = this.#clock.wait(500, stop.signal).then(() => this.#socket.socket.terminate(), () => {})
        await this.#closed.promise
        stop.abort()
        await timer
      }
      return {transport_closed: true, responses_observed: this.#completed.size, events_observed: this.#events,
        bytes_observed: this.#bytes, failed: this.#failure !== undefined}
    })
  }
}

function responseResult(response: Record<string, Json>): ToolResult {
  const usage = textUsage(response.usage), metadata = {response: immutable(response)}
  if (response.status !== 'completed') return {isError: true, content: {error: 'Realtime response did not complete', usage, metadata}}
  if (!Array.isArray(response.output)) throw new Error('Missing response output')
  let text = ''
  const calls: GenerationResult['calls'][number][] = []
  for (const item of response.output) {
    if (!isObject(item)) throw new Error('Invalid response item')
    if (item.type === 'function_call') {
      if (typeof item.call_id !== 'string' || typeof item.name !== 'string' || typeof item.arguments !== 'string' || calls.length >= 16)
        throw new Error('Invalid function call')
      try {calls.push({id: item.call_id, name: item.name, args: JSON.parse(item.arguments) as Json})}
      catch {calls.push({id: item.call_id, name: item.name, error: 'Function arguments are not complete JSON'})}
    } else if (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!isObject(part) || part.type !== 'output_text' || typeof part.text !== 'string') throw new Error('Unsupported response content')
        text += part.text
      }
    } else throw new Error('Unsupported response item')
  }
  return {isError: false, content: readGeneration({status: calls.length ? 'tool_calls' : 'completed', text, calls,
    continuation: null, usage, metadata})}
}

// Realtime includes cached input in input_tokens. Keep the original counters in
// metadata and translate only an explicitly observed text-only tariff profile.
function textUsage(value: unknown): Json {
  if (!isObject(value) || !isObject(value.input_token_details) || !isObject(value.output_token_details)) return null
  const input = value.input_token_details, output = value.output_token_details
  if (input.audio_tokens !== 0 || output.audio_tokens !== 0 || input.image_tokens !== undefined && input.image_tokens !== 0
    || !Number.isSafeInteger(input.cached_tokens) || input.text_tokens !== value.input_tokens || output.text_tokens !== value.output_tokens) return null
  return {prompt_tokens: value.input_tokens as Json, completion_tokens: value.output_tokens as Json,
    prompt_tokens_details: {cached_tokens: input.cached_tokens as Json}}
}
