import type OpenAI from 'openai'
import {httpRefusal, responseFailure, unresolved} from './failure.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import type {Schema} from '../../../runtime/linking/contract.ts'
import {segmentSamples, transcriptionContract} from '../../../runtime/models/transcription.ts'
import {Content} from '../../../runtime/memory/content.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import {modelAccessRefused, type ModelAccess} from '../access.ts'
import type {Logger} from '../../../utils/log.ts'
import {readJsonText, readObjectEnvelope} from '../../../utils/json-text.ts'
import {isObject} from '../../../utils/object.ts'
import {providerRouting} from './routing.ts'
import {openRouterClient} from './client.ts'

export type TranscriptionSelection = Readonly<{id: string; version: string; audio: Readonly<{encoding: string; channels: number; sample_rate: number; max_samples: number}>;
  input_modalities: readonly string[]; output_modalities: readonly string[]; defaults: Readonly<Record<string, Value>>; settings: Schema}>

// An audio chat model recognizes speech only as this fixed request says: the
// spoken words in their own language, and empty text for audio without words.
// Without the schema the model describes silence in a sentence ("there is no
// speech in the audio"), which a transcript would then carry as speech.
const instructions = 'You are a speech recognizer. Write down exactly the words spoken in the audio, in the language they are spoken, with ordinary punctuation. Do not translate, summarize, describe sounds or add commentary. When no words are spoken, the text is empty.'
const transcript = {type: 'object', properties: {text: {type: 'string', description: 'The words spoken in the audio; empty when none are spoken.'}},
  required: ['text'], additionalProperties: false}
// Fifteen seconds of speech is well under a hundred words.
export const transcriptionTokens = 1024

// The container states the declared format; the samples are the original bytes.
function wav(pcm: Buffer, rate: number): string {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm]).toString('base64')
}

// The recognizer's one Chat request, whichever route carries it.
export function transcriptionRequest(pcm16: string, rate: number, tokens = transcriptionTokens) {
  return {temperature: 0, max_tokens: tokens,
    response_format: {type: 'json_schema', json_schema: {name: 'transcript', strict: true, schema: transcript}},
    messages: [{role: 'system', content: instructions},
      {role: 'user', content: [{type: 'input_audio', input_audio: {data: wav(Buffer.from(pcm16, 'base64'), rate), format: 'wav'}}]}]}
}

// The words a complete response reports, or nothing when it misses the schema.
export function transcriptionText(body: Readonly<Record<string, unknown>>): string | undefined {
  const choice = Array.isArray(body.choices) && isObject(body.choices[0]) ? body.choices[0] : undefined
  const message = choice && isObject(choice.message) ? choice.message : undefined
  let text: unknown
  try {text = choice?.finish_reason === 'stop' && typeof message?.content === 'string' ? readObjectEnvelope(readJsonText(message.content))?.text : undefined}
  catch {return undefined}
  return typeof text === 'string' && Buffer.byteLength(text) <= 65536 ? text.trim() : undefined
}

export function transcriptionDefinition(descriptor: TranscriptionSelection, route: string) {
  assertTranscription(descriptor)
  return transcriptionContract(descriptor.id, route, descriptor.audio)
}

function assertTranscription(descriptor: TranscriptionSelection): void {
  if (descriptor.audio.encoding !== 'pcm_s16le' || descriptor.audio.channels !== 1
    || descriptor.input_modalities.join() !== 'audio' || descriptor.output_modalities.join() !== 'text')
    throw new Error('Unsupported OpenRouter transcription configuration')
  if (!descriptor.id || !descriptor.version || descriptor.audio.sample_rate !== 16000 || !Number.isSafeInteger(descriptor.audio.max_samples)
    || descriptor.audio.max_samples < 1 || descriptor.audio.max_samples > 240000) throw new Error('Invalid finite transcription configuration')
}

export class OpenRouterTranscription implements Executor {
  readonly #key: ModelAccess['key']
  readonly #send: typeof fetch
  readonly #log: Logger | undefined
  readonly #selected: TranscriptionSelection
  readonly #routing: Readonly<Record<string, Value>>
  readonly #body: Content
  readonly #definition: ReturnType<typeof transcriptionDefinition>

  constructor(selected: TranscriptionSelection, access: ModelAccess, send: typeof fetch = fetch, log?: Logger) {
    this.#definition = transcriptionDefinition(selected, 'through OpenRouter')
    this.#selected = capture(selected, Number.MAX_SAFE_INTEGER) as TranscriptionSelection
    const properties = selected.settings.properties
    const extra = isObject(properties) && isObject(properties.extra_body) ? properties.extra_body.properties : undefined
    const schema = isObject(extra) ? extra.provider : undefined
    this.#routing = providerRouting((selected.defaults.extra_body as {provider?: Value} | undefined)?.provider, isObject(schema) ? schema : undefined)
    this.#key = access.key.bind(access)
    this.#send = send
    this.#log = log?.scope('openrouter.transcription')
    this.#body = new Content({model: selected.id, revision: selected.version, audio: selected.audio, routing: this.#routing, access: access.identity}, 16384)
  }

  binding(id: string): BindingDefinition {
    return {id, body: this.#body.value, ...this.#definition, executor: this}
  }
  validate(body: Content) {
    if (body.ref !== this.#body.ref) throw new Error('Selected transcription binding changed')
  }

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    const pcm16 = (ctx.input as {pcm16: string}).pcm16
    let samples: number
    try {samples = segmentSamples(this.#selected.audio, pcm16)}
    catch {return {status: 'failed', value: {error: 'Invalid finite PCM16 segment'}}}
    let key: string
    try {key = await this.#key(ctx.signal)}
    catch {return modelAccessRefused}
    ctx.signal.throwIfAborted()
    const client = openRouterClient(key, this.#send, {timeout: 120000, operation: {path: '/chat/completions', responseBytes: 262144}}, log)
    const request = {model: this.#selected.id, provider: this.#routing, ...transcriptionRequest(pcm16, this.#selected.audio.sample_rate)}
    log?.emit('trace', 'transcription.dispatch', {count: samples})
    let wire: Record<string, Value>
    try {wire = await client.chat.completions.create(request as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
      {signal: ctx.signal}) as unknown as Record<string, Value>}
    catch (error) {
      return await httpRefusal(error, 'transcription', log) ?? unresolved(error, 'transcription', log)
    }
    const failure = responseFailure(wire, 'transcription', log)
    if (failure) return failure
    const usage = isObject(wire?.usage) ? wire.usage : null, text = isObject(wire) ? transcriptionText(wire) : undefined
    if (!usage || text === undefined || wire.model !== this.#selected.id) {
      log?.emit('warn', 'transcription.invalid', {outcome: 'failed'})
      return {status: 'failed', value: {error: 'Unusable transcription or unexpected response model', usage}}
    }
    log?.emit('trace', 'transcription.completed', {count: samples, outcome: 'completed'})
    return {status: 'completed', value: {model: this.#selected.id, revision: wire.model, samples, text, usage}}
  }
}
