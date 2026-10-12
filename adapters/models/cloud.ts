import {GatewayClient, GatewayFailure, type GenerationProfile, type ChatSubmission, type Replay, type OperationPage} from '@berry/cloud-client/gateway'
import {ResponsesStream} from '@berry/cloud-client/responses'
import {ChatStream, readChatInput, readChatReasoning} from '@berry/cloud-client/chat'
import {GenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {readGeneration, type GenerationInput, type GenerationResult} from '../../machine/models/generation.ts'
import {readToolChoice} from '../../machine/models/tool-choice.ts'
import {validateValue, type ToolDefinition, type Schema} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {chatMessages, replayContinuation} from './chat.ts'
import {inputText, modelContent, outputInstructions, outputSchema, outputText, toolSchema, toolCall} from './format.ts'
import {modelJson} from './json-text.ts'
import {normalizeUsage} from './usage.ts'
import {MediaType} from '../../utils/media-type.ts'
import {cloudSubmission} from './cloud-operation.ts'
import {objectToolCodec} from './dialect.ts'

type Prepared = Readonly<{serviceRevision: string; input: string; tools: readonly ToolDefinition[]; output?: Schema; toolCodec?: 'object-root-v1'}>

function textContent(value: Json): string {
  const media = modelContent(value)
  if (!media) return inputText(value)
  return media.parts.map(part => {
    if (!('text' in part)) throw new Error('This Cloud model profile accepts text input only')
    return part.text
  }).join('\n')
}
function imageContent(value: Json, chat = false): Json {
  const media = modelContent(value)
  if (!media) return inputText(value)
  return media.parts.map(part => {
    if ('text' in part) return {type: chat ? 'text' : 'input_text', text: part.text}
    const mime = new MediaType(part.mediaType)
    if (!('raw' in part) || Object.keys(mime.parameters).length || !['image/png', 'image/jpeg', 'image/webp'].includes(mime.essence)) {
      throw new Error('This Cloud profile requires immutable inline PNG, JPEG or WebP image bytes without MIME parameters; URLs and other media cannot be counted as the same retained input')
    }
    return chat ? {type: 'image_url', image_url: {url: mime.dataURL(part.raw), detail: 'auto'}}
      : {type: 'input_image', image_url: mime.dataURL(part.raw), detail: 'auto'}
  })
}

/** Cloud generation. History owns requests and Ports; Cloud owns dispatch and billing. */
export class CloudGeneration extends GenerationResource {
  readonly definition: ToolDefinition = {name: 'generate', description: 'Generate one response using the account allowance and retained Cloud operation.',
    input: {type: 'object'}, output: {type: 'object'}}
  readonly #client: GatewayClient
  readonly #profile: GenerationProfile
  readonly #active: boolean
  get #responses() {return this.#profile.profile.startsWith('berry-cloud-responses-')}
  get #stream() {return ['berry-cloud-responses-stream-v1', 'berry-cloud-chat-stream-v1'].includes(this.#profile.profile)}
  get #expanded() {return this.#stream || ['berry-cloud-responses-request-v1', 'berry-cloud-chat-request-v1'].includes(this.#profile.profile)}
  constructor(descriptor: GenerationDescriptor, profile: GenerationProfile, client: GatewayClient, access: ModelAccess, active: boolean) {
    super(descriptor, access)
    this.#profile = profile; this.#client = client; this.#active = active
  }
  override get unavailable() {
    return !this.#active ? 'This Cloud model profile is retained for recovery. Refresh Cloud models and reopen the machine to select an available profile.' : undefined
  }
  override get admission(): Json {
    return {funding: 'current-account-period', inputReservation: this.#profile.reservation === 'estimated-tokens-v1'
      ? 'server-estimated-input-with-bounded-company-coverage' : this.#responses ? 'supplier-counted-native-input' : 'verified-full-context-ceiling',
      inputTokens: this.#profile.contextTokens, outputTokens: this.#profile.outputTokens,
      recovery: 'Read the original Cloud operation; missing output never permits resubmission.'}
  }
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json {
    if (this.unavailable) throw new Error(this.unavailable)
    validateValue(settings, this.descriptor.settings)
    const max = settings.max_output_tokens
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > this.#profile.outputTokens) throw new Error('Invalid Cloud output allowance')
    if (input.tools.length > (this.#expanded ? 128 : 32) || input.tools.length && !this.#profile.tools || input.output && !this.#profile.structuredOutput) throw new Error('Unsupported Cloud generation capability')
    const choice = readToolChoice(input.toolChoice, input.tools)
    if (typeof choice !== 'string') throw new Error('This Cloud profile supports auto and none tool choice only')
    const responses = this.#responses
    const messages = chatMessages(input, outputInstructions(input.instructions, input.output && outputSchema(input.output)), this.#expanded ? value => imageContent(value, !responses) : textContent, turn => {
      if (responses) {
        const original = turn.response.continuation
        if (!Array.isArray(original)) throw new Error('Cloud Responses continuation requires its original output items')
        return original.map(item => {
          if (!isObject(item) || item.type !== 'function_call' || typeof item.arguments !== 'string') return item
          try {JSON.parse(item.arguments); return item} catch { /* Preserve rejected source in History; encode it as data for replay. */ }
          if (!turn.response.calls.some(call => call.id === item.call_id && call.error) || !turn.results.some(result => result.id === item.call_id && result.outcome.status === 'failed')) throw new Error('Malformed function continuation requires its recorded rejection')
          return {...item, arguments: JSON.stringify({invalid_json_arguments: item.arguments})}
        })
      }
      const original = turn.response.continuation
      if (contextChanged && isObject(original) && original.reasoning_details != null
        && (!Array.isArray(original.reasoning_details) || original.reasoning_details.some(detail =>
          !isObject(detail) || detail.type !== 'reasoning.text' || typeof detail.text !== 'string'
          || Object.keys(detail).some(key => !['type', 'text', 'format', 'index'].includes(key))))) {
        throw new Error('Context edit cannot replay Cloud reasoning under a changed prefix')
      }
      const message = replayContinuation(turn)
      if (!isObject(message) || message.role !== 'assistant') throw new Error('Cloud text continuation requires its original assistant message')
      return message
    })
    const nativeInput = responses ? messages.flatMap(message => {
      if (Array.isArray(message)) return message
      if (!isObject(message)) throw new Error('Invalid Cloud Responses input message')
      return [message.role === 'tool' ? {type: 'function_call_output', call_id: message.tool_call_id!, output: message.content!} : message]
    }) : messages
    const body = {...(responses ? {input: nativeInput, max_output_tokens: max} : {messages, max_tokens: max}), stream: this.#stream,
      ...(settings.temperature === undefined ? {} : {temperature: settings.temperature}),
      ...(settings.effort === undefined ? {} : {reasoning: {effort: settings.effort}}),
      ...(input.tools.length ? {tools: input.tools.map(tool => {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error('Tool name is not supported by this Cloud profile')
        const schema = toolSchema(tool)
        const declaration = {name: tool.name, description: tool.description,
          parameters: this.#expanded && !responses ? objectToolCodec(schema).schema : schema, strict: false}
        return responses ? {type: 'function', ...declaration} : {type: 'function', function: declaration}
      }), ...(choice === 'auto' ? {} : {tool_choice: choice})} : {})}
    const source = JSON.stringify(body)
    if (nativeInput.length > (this.#expanded ? 512 : 128) || Buffer.byteLength(source) > (this.#expanded ? 786432 : 24576)) throw new Error(this.#expanded
      ? 'Cloud generation requests allow at most 512 input items and 768 KiB of complete input, including images and tools; reduce the input before preparing another request'
      : 'Cloud text requests allow at most 128 input items and 24 KiB of complete input; select a smaller context before preparing another request')
    if (this.#expanded && !responses) readChatInput(source, {stream: this.#stream, outputTokens: this.#profile.outputTokens,
      tools: this.#profile.tools, structuredOutput: this.#profile.structuredOutput, reasoningEfforts: this.#profile.reasoningEfforts})
    return immutable({serviceRevision: this.#profile.revision, input: source, tools: input.tools,
      ...(this.#expanded && !responses ? {toolCodec: 'object-root-v1'} : {}), ...(input.output === undefined ? {} : {output: input.output})})
  }
  #request(args: unknown, callId: string): {prepared: Prepared; submission: ChatSubmission} {
    const prepared = immutable(args) as Prepared
    if (!isObject(prepared) || !hasKeys(prepared, ['serviceRevision', 'input', 'tools'], ['output', 'toolCodec'])
      || prepared.toolCodec !== undefined && prepared.toolCodec !== 'object-root-v1'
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
    let submissionStatus: number | undefined
    try {await this.#client.submit(submission, call.signal)} catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof GatewayFailure) submissionStatus = error.status
    }
    const submissionObservation = submissionStatus === undefined ? '' : ` Cloud submission returned HTTP ${submissionStatus}.`
    let replay: Replay
    try {replay = await this.#client.wait(submission, call.signal, undefined, stream?.observe)}
    catch {throw new Error(`Cloud operation observation is unavailable.${submissionObservation} The accepted call and possible charge remain unresolved; recovery only reads the original operation.`)}
    const result = this.#result(prepared, replay, stream?.decoder)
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
    const decoder = this.#responses ? new ResponsesStream() : new ChatStream()
    let format: string | undefined
    return {decoder, observe: async (page: OperationPage) => {
      for (const observation of page.observations) {
        if (observation.kind === 'transport' && typeof observation.detail.format === 'string') format = observation.detail.format
        if (observation.kind !== 'chunk' || format !== 'sse') continue
        const deltas = decoder.feed(Buffer.from(observation.bodyBase64, 'base64'))
        if (!deltas.length) continue
        call.signal.throwIfAborted()
        // Batch publication at the original retained chunk boundary, rather than
        // writing History for every token. Journal boundaries survive reconnect;
        // native sequence bounds identify the same text on every replay.
        const sequence = deltas.length === 1 ? String(deltas[0]!.sequence) : `${deltas[0]!.sequence}-${deltas.at(-1)!.sequence}`
        await call.port?.emit({id: `${call.id}/${this.#responses ? 'responses' : 'chat'}/${sequence}`, kind: 'message', content: deltas.map(delta => delta.text).join('')})
      }
    }}
  }
  #result(request: Prepared, replay: Replay, stream?: ResponsesStream | ChatStream): ToolResult | undefined {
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
    if (this.#responses) return this.#responsesResult(request, body, replay.providerId, evidence)
    if (!isObject(body) || body.id !== replay.providerId || body.model !== this.#profile.model || !Array.isArray(body.choices) || body.choices.length !== 1) return undefined
    const choice = body.choices[0]
    if (!isObject(choice) || !isObject(choice.message) || choice.message.role !== 'assistant' || typeof choice.finish_reason !== 'string') return undefined
    const message = choice.message
    if (message.content !== null && typeof message.content !== 'string') return undefined
    if (message.refusal !== undefined && message.refusal !== null && typeof message.refusal !== 'string') return undefined
    let reasoning: Record<string, unknown>
    try {reasoning = readChatReasoning(message)} catch {return undefined}
    let text = (message.content ?? '') + (message.refusal ?? '')
    const status: GenerationResult['status'] = message.refusal || choice.finish_reason === 'content_filter' ? 'refused'
      : choice.finish_reason === 'stop' ? 'completed' : choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete'
    const calls: GenerationResult['calls'][number][] = [], wire: Json[] = []
    if (status === 'tool_calls') {
      if (!Array.isArray(message.tool_calls) || !message.tool_calls.length || message.tool_calls.length > (this.#expanded ? 128 : 32)) return undefined
      for (const native of message.tool_calls) {
        if (!isObject(native) || native.type !== 'function' || typeof native.id !== 'string' || !isObject(native.function)
          || typeof native.function.name !== 'string' || typeof native.function.arguments !== 'string') return undefined
        const name = native.function.name, args = native.function.arguments
        calls.push(toolCall(native.id, name, request.tools, () => {
          const declared = request.tools.find(tool => tool.name === name)
          return request.toolCodec && declared ? objectToolCodec(toolSchema(declared)).decode(modelJson(args)) : modelJson(args)
        }))
        wire.push({id: native.id, type: 'function', function: {name, arguments: args}})
      }
    } else if (status === 'completed' && Array.isArray(message.tool_calls) && message.tool_calls.length) return undefined
    let error: string | undefined
    if (status === 'completed' && request.output) try {text = outputText(text, request.output)} catch (cause) {error = (cause as Error).message}
    const result = readGeneration({status, text, calls, ...(error ? {error} : {}),
      continuation: {role: 'assistant', content: message.content, ...reasoning, ...(wire.length ? {tool_calls: wire} : {})},
      usage: normalizeUsage((body.usage ?? null) as Json, ['prompt_tokens', 'completion_tokens']),
      metadata: {model: body.model, finish_reason: choice.finish_reason, cloud: evidence},
      ...(status === 'incomplete' && choice.finish_reason === 'length' ? {incomplete_details: {reason: 'max_output_tokens'}} : {})})
    return {isError: false, content: result as unknown as Json}
  }
  #responsesResult(request: Prepared, body: unknown, providerId: string | null, evidence: Json): ToolResult | undefined {
    if (!isObject(body) || body.model !== this.#profile.model || body.id !== providerId || !Array.isArray(body.output)
      || !['completed', 'incomplete'].includes(String(body.status))) return undefined
    const calls: GenerationResult['calls'][number][] = []
    let text = '', refused = false
    for (const item of body.output) {
      if (!isObject(item)) return undefined
      if (item.type === 'message') {
        if (item.role !== 'assistant' || !Array.isArray(item.content) || body.status === 'completed' && item.status !== 'completed') return undefined
        for (const part of item.content) {
          if (!isObject(part)) return undefined
          if (part.type === 'output_text' && typeof part.text === 'string') text += part.text
          else if (part.type === 'refusal' && typeof part.refusal === 'string') {refused = true; text += part.refusal}
          else return undefined
        }
      } else if (item.type === 'function_call') {
        if (typeof item.call_id !== 'string' || typeof item.name !== 'string' || typeof item.arguments !== 'string') return undefined
        if (body.status === 'completed') {
          if (item.status !== 'completed' || calls.length === (this.#expanded ? 128 : 32) || calls.some(call => call.id === item.call_id)) return undefined
          const args = item.arguments
          calls.push(toolCall(item.call_id, item.name, request.tools, () => modelJson(args)))
        }
      } else return undefined // Unsupported reasoning or server tools remain evidence, never silently dropped.
    }
    if (refused && calls.length) return undefined
    const status: GenerationResult['status'] = body.status === 'incomplete' ? 'incomplete' : refused ? 'refused' : calls.length ? 'tool_calls' : 'completed'
    let error: string | undefined
    if (status === 'completed' && request.output) try {text = outputText(text, request.output)} catch (cause) {error = (cause as Error).message}
    const result = readGeneration({status, text, calls, ...(error ? {error} : {}), continuation: body.output,
      usage: normalizeUsage((body.usage ?? null) as Json, ['input_tokens', 'output_tokens']),
      metadata: {model: body.model, response_status: String(body.status), cloud: evidence},
      ...(status === 'incomplete' && isObject(body.incomplete_details) && body.incomplete_details.reason === 'max_output_tokens' ? {incomplete_details: {reason: 'max_output_tokens'}} : {})})
    return {isError: false, content: result as unknown as Json}
  }
}
