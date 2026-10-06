import {createHash} from 'node:crypto'
import {GatewayClient, GatewayFailure, type ModelProfile, type ChatSubmission, type Replay} from '@berry/cloud-client/gateway'
import {GenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {readGeneration, type GenerationInput, type GenerationResult} from '../../machine/models/generation.ts'
import {readToolChoice} from '../../machine/models/tool-choice.ts'
import {validateValue, type ToolDefinition, type Schema} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {chatMessages, replayContinuation} from '../../adapters/models/chat.ts'
import {inputText, modelContent, outputInstructions, outputSchema, outputText, toolSchema, toolCall} from '../../adapters/models/format.ts'
import {modelJson} from '../../adapters/models/json-text.ts'
import {normalizeUsage} from '../../adapters/models/usage.ts'

type Prepared = Readonly<{serviceRevision: string; input: string; tools: readonly ToolDefinition[]; output?: Schema}>

function textContent(value: Json): string {
  const media = modelContent(value)
  if (!media) return inputText(value)
  return media.parts.map(part => {
    if (!('text' in part)) throw new Error('This Cloud model profile accepts text input only')
    return part.text
  }).join('\n')
}

/** Finite Cloud generation. History owns requests; Cloud owns dispatch and billing. */
export class CloudGeneration extends GenerationResource {
  readonly definition: ToolDefinition = {name: 'generate', description: 'Generate one response using the account allowance and retained Cloud operation.',
    input: {type: 'object'}, output: {type: 'object'}}
  readonly #client: GatewayClient
  readonly #profile: ModelProfile
  readonly #active: boolean
  constructor(descriptor: GenerationDescriptor, profile: ModelProfile, client: GatewayClient, access: ModelAccess, active: boolean) {
    super(descriptor, access)
    this.#profile = profile; this.#client = client; this.#active = active
  }
  override get unavailable() {
    return !this.#active ? 'This Cloud model profile is retained for recovery. Refresh Cloud models and reopen the machine to select an available profile.' : undefined
  }
  override get admission(): Json {
    return {funding: 'current-account-period', inputReservation: 'verified-full-context-ceiling',
      inputTokens: this.#profile.contextTokens, outputTokens: this.#profile.outputTokens,
      recovery: 'Read the original Cloud operation; missing output never permits resubmission.'}
  }
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>): Json {
    if (this.unavailable) throw new Error(this.unavailable)
    validateValue(settings, this.descriptor.settings)
    const max = settings.max_output_tokens
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > this.#profile.outputTokens) throw new Error('Invalid Cloud output allowance')
    if (input.tools.length > 32 || input.tools.length && !this.#profile.tools || input.output && !this.#profile.structuredOutput) throw new Error('Unsupported Cloud generation capability')
    const choice = readToolChoice(input.toolChoice, input.tools)
    if (typeof choice !== 'string') throw new Error('This Cloud profile supports auto and none tool choice only')
    const messages = chatMessages(input, outputInstructions(input.instructions, input.output && outputSchema(input.output)), textContent, turn => {
      const message = replayContinuation(turn)
      if (!isObject(message) || message.role !== 'assistant') throw new Error('Cloud text continuation requires its original assistant message')
      return message
    })
    const body = {messages, stream: false, max_tokens: max,
      ...(settings.temperature === undefined ? {} : {temperature: settings.temperature}),
      ...(input.tools.length ? {tools: input.tools.map(tool => {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error('Tool name is not supported by this Cloud profile')
        return {type: 'function', function: {name: tool.name, description: tool.description, parameters: toolSchema(tool), strict: false}}
      }), ...(choice === 'auto' ? {} : {tool_choice: choice})} : {})}
    const source = JSON.stringify(body)
    if (messages.length > 128 || Buffer.byteLength(source) > 24576) throw new Error('Cloud text requests allow at most 128 messages and 24 KiB of complete input; select a smaller context before preparing another request')
    return immutable({serviceRevision: this.#profile.revision, input: source, tools: input.tools, ...(input.output === undefined ? {} : {output: input.output})})
  }
  #request(args: unknown, callId: string): {prepared: Prepared; submission: ChatSubmission} {
    const prepared = immutable(args) as Prepared
    if (!isObject(prepared) || !hasKeys(prepared, ['serviceRevision', 'input', 'tools'], ['output'])
      || prepared.serviceRevision !== this.#profile.revision || typeof prepared.input !== 'string' || !Array.isArray(prepared.tools)) throw new Error('Invalid retained Cloud model request')
    // The globally scoped machine call ID survives process loss. UUIDv8 carries
    // this deterministic mapping; no additional mutable execution index exists.
    const bytes = createHash('sha256').update('berry-cloud-machine-call-v1\0').update(callId).digest().subarray(0, 16)
    bytes[6] = (bytes[6]! & 15) | 128; bytes[8] = (bytes[8]! & 63) | 128
    const hex = bytes.toString('hex'), id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    return {prepared, submission: {id, periodId: 'current', serviceRevision: prepared.serviceRevision, input: prepared.input}}
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    const {prepared, submission} = this.#request(args, call.id)
    // A lost POST acknowledgement permits only observation of this identity.
    let submissionStatus: number | undefined
    try {await this.#client.submit(submission, call.signal)} catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof GatewayFailure) submissionStatus = error.status
    }
    const submissionObservation = submissionStatus === undefined ? '' : ` Cloud submission returned HTTP ${submissionStatus}.`
    let replay: Replay
    try {replay = await this.#client.wait(submission, call.signal)}
    catch {throw new Error(`Cloud operation observation is unavailable.${submissionObservation} The accepted call and possible charge remain unresolved; recovery only reads the original operation.`)}
    const result = this.#result(prepared, replay)
    if (!result) throw new Error(`Cloud operation observation is ${replay.state}.${submissionObservation} No valid complete model result was established. Preserve the original request and reconcile that operation; do not regenerate it.`)
    return result
  }
  async recover(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined> {
    const {prepared, submission} = this.#request(args, call.id)
    try {return this.#result(prepared, await this.#client.recover(submission, call.signal))}
    catch {return undefined}
  }
  #result(request: Prepared, replay: Replay): ToolResult | undefined {
    if (replay.state === 'cancelled') return {isError: true, content: {error: 'Cloud cancelled this operation before dispatch.', receipt: replay.page as unknown as Json}}
    if (replay.state !== 'complete' || replay.format !== 'json') return undefined
    // Ordered observations retain the exact bytes once, independently of parsing
    // and the finite continuation. The last page also projects the receipt.
    const {observations: _pageObservations, ...receipt} = replay.page!
    const evidence = {receipt, providerId: replay.providerId, observations: replay.observations} as unknown as Json
    if (!replay.success) return {isError: true, content: {error: 'Cloud retained a complete supplier error. No replacement request was sent.', evidence}}
    let body: unknown
    try {body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(replay.body))} catch {return undefined}
    if (!isObject(body) || body.model !== this.#profile.model || !Array.isArray(body.choices) || body.choices.length !== 1) return undefined
    const choice = body.choices[0]
    if (!isObject(choice) || !isObject(choice.message) || choice.message.role !== 'assistant' || typeof choice.finish_reason !== 'string') return undefined
    const message = choice.message
    if (message.content !== null && typeof message.content !== 'string') return undefined
    let text = message.content ?? ''
    const status: GenerationResult['status'] = message.refusal || choice.finish_reason === 'content_filter' ? 'refused'
      : choice.finish_reason === 'stop' ? 'completed' : choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete'
    const calls: GenerationResult['calls'][number][] = [], wire: Json[] = []
    if (status === 'tool_calls') {
      if (!Array.isArray(message.tool_calls) || !message.tool_calls.length || message.tool_calls.length > 32) return undefined
      for (const native of message.tool_calls) {
        if (!isObject(native) || native.type !== 'function' || typeof native.id !== 'string' || !isObject(native.function)
          || typeof native.function.name !== 'string' || typeof native.function.arguments !== 'string') return undefined
        const name = native.function.name, args = native.function.arguments
        calls.push(toolCall(native.id, name, request.tools, () => modelJson(args)))
        wire.push({id: native.id, type: 'function', function: {name, arguments: args}})
      }
    } else if (status === 'completed' && Array.isArray(message.tool_calls) && message.tool_calls.length) return undefined
    let error: string | undefined
    if (status === 'completed' && request.output) try {text = outputText(text, request.output)} catch (cause) {error = (cause as Error).message}
    const result = readGeneration({status, text, calls, ...(error ? {error} : {}),
      continuation: {role: 'assistant', content: message.content, ...(wire.length ? {tool_calls: wire} : {})},
      usage: normalizeUsage((body.usage ?? null) as Json, ['prompt_tokens', 'completion_tokens']),
      metadata: {model: body.model, finish_reason: choice.finish_reason, cloud: evidence},
      ...(status === 'incomplete' && choice.finish_reason === 'length' ? {incomplete_details: {reason: 'max_output_tokens'}} : {})})
    return {isError: false, content: result as unknown as Json}
  }
}
