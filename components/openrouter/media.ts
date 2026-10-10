import OpenAI from 'openai'
import {readFileSync} from 'node:fs'
import {MediaGenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {MediaGenerationDescriptor} from '../../machine/models/descriptor.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateValue, type Schema, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {fileBytes, readFile, retainFile} from '../../machine/files.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {BindingContext} from '../contracts.ts'
import {isObject} from '../../utils/object.ts'
import {validateBase64} from '../../utils/base64.ts'
import {MediaType} from '../../utils/media-type.ts'

const endpoint = 'https://openrouter.ai/api/v1'
export const mediaImplementation = address([readFileSync(new URL('./media.ts', import.meta.url), 'utf8'),
  readFileSync(new URL('./package.json', import.meta.resolve('openai')), 'utf8')])
const ref: Schema = {type: 'object', properties: {$ref: {type: 'string'}}, required: ['$ref'], additionalProperties: false}
export function mediaInput(operation: MediaGenerationDescriptor['operation'], settings: Schema): Schema {
  return {type: 'object', properties: {prompt: {type: 'string'}, reference: ref,
    references: {type: 'array', items: ref}, settings,
    ...(operation === 'video-generation' ? {first_frame: ref, last_frame: ref} : {})}, required: ['prompt'], additionalProperties: false}
}
type Call = Parameters<Tool['execute']>[1]
const operationId = (call: Call) => call.attempt?.id ?? call.id
const jobId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)
const result = (message: string, receipt?: Json): ToolResult => ({isError: true, content: {message, ...(receipt === undefined ? {} : {receipt})}})

// One supplied model owns the provider protocol. Scoped State retains original
// jobs; Control owns failure retries and Usage owns the original reported cost.
export class OpenRouterMedia extends MediaGenerationResource {
  static readonly endpoint = endpoint
  readonly definition: ToolDefinition
  readonly #key: string
  readonly #send: typeof fetch
  readonly #clock: Clock
  readonly #context: BindingContext | undefined
  constructor(descriptor: MediaGenerationDescriptor, key: string, send: typeof fetch, clock: Clock,
    access: ModelAccess, context?: BindingContext) {
    super(descriptor, access)
    this.#key = key; this.#send = send; this.#clock = clock; this.#context = context
    this.definition = {name: descriptor.connection, description: `Generate retained ${descriptor.output_modalities.join('/')} with ${descriptor.id}. References must be admitted Content files. Recovery observes the original job; it never repeats an uncertain submission.`,
      input: descriptor.input, output: {type: 'object'}}
  }
  override get unavailable(): string | undefined {return this.#context?.content.retain ? undefined : 'Media generation requires the installed component Content and State access'}
  prepare(input: Json, settings: Readonly<Record<string, Json>>): Json {
    validateValue(input, this.descriptor.input)
    if (!isObject(input) || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000)
      throw new Error('Media prompt must contain 1–8,000 characters')
    const configured = {...settings, ...(isObject(input.settings) ? input.settings : {})}
    validateValue(configured, this.descriptor.settings)
    const references = [...(input.reference ? [input.reference] : []), ...(Array.isArray(input.references) ? input.references : [])]
    if (references.length > 4 || references.length && (input.first_frame || input.last_frame)
      || input.last_frame && !input.first_frame) throw new Error('Use at most four references or ordered first/last frames, without mixing modes')
    return immutable({...input, settings: configured})
  }
  async #bytes(response: Response, limit: number): Promise<Uint8Array> {
    if (!response.body) throw new Error('Empty provider response')
    const chunks: Uint8Array[] = []; let count = 0
    for await (const chunk of response.body) {
      count += chunk.length
      if (count > limit) throw new Error('Provider response exceeds the media allowance')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  async #request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Json, binary?: false): Promise<Json>
  async #request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body: undefined, binary: true): Promise<Response>
  async #request(method: 'GET' | 'POST', path: string, signal: AbortSignal, body?: Json, binary = false): Promise<Json | Response> {
    let dispatched = false
    let status: number | undefined
    const client = new OpenAI({apiKey: this.#key, baseURL: endpoint, maxRetries: 0,
      fetch: async (url, init) => {
        if (dispatched) throw new Error('SDK attempted to repeat a single media request')
        dispatched = true
        const request = new Request(url, init)
        if (request.url !== endpoint + path || request.method !== method) throw new Error('Unexpected media SDK destination')
        const response = await this.#send(request.url, {method, headers: request.headers,
          ...(method === 'POST' ? {body: await request.text()} : {}), signal, redirect: 'error'})
        status = response.status
        if (binary && response.ok) return response
        const bytes = await this.#bytes(response, response.ok ? 48 * 1024 * 1024 : 65536)
        return new Response(Buffer.from(bytes), {status: response.status, headers: response.headers})
      }})
    try {
      // The SDK's Sora/images helpers use different paths and multipart fields.
      // Its public request transport preserves OpenRouter's documented JSON API.
      const request = client.request<Json>({method: method === 'POST' ? 'post' : 'get', path, ...(body === undefined ? {} : {body}), signal})
      if (binary) return await request.asResponse()
      const value = await request
      // The SDK adds a non-enumerable _request_id to parsed objects. Retain the
      // JSON response fields, without leaking SDK metadata into machine values.
      return isObject(value) ? {...value} as Json : value
    } catch {
      signal.throwIfAborted()
      throw new Error((method === 'POST' ? 'Media submission acknowledgement was lost or refused; original effects and cost remain unconfirmed'
        : 'Original media job observation failed') + (status === undefined ? '' : ` (HTTP ${status})`))
    }
  }
  #contextRequired(): BindingContext {
    if (!this.#context?.content.retain) throw new Error(this.unavailable ?? 'Media storage unavailable')
    return this.#context
  }
  #keyFor(call: Call): string {return address({connection: this.id, identity: this.identity, operation: operationId(call)})}
  async #write(call: Call, value: Json): Promise<void> {
    const {state} = this.#contextRequired(), key = this.#keyFor(call)
    const previous = await state.get('media-generations', key)
    await state.set('media-generations', key, previous.version, value)
  }
  async #reference(value: Json, call: Call): Promise<Json> {
    if (!call.memory || !isObject(value) || typeof value.$ref !== 'string') throw new Error('Reference requires admitted file operands')
    const file = readFile(await call.memory.get(value.$ref))
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mediaType) || file.bytes > 4 * 1024 * 1024)
      throw new Error('Reference must be a PNG, JPEG or WebP of at most 4 MiB')
    const bytes = Buffer.concat(await Array.fromAsync(fileBytes(call.memory, file, 0, file.bytes, call.signal)))
    return {type: 'image_url', image_url: {url: `data:${file.mediaType};base64,${bytes.toString('base64')}`}}
  }
  async execute(args: unknown, call: Call): Promise<ToolResult> {
    const input = this.prepare(args as Json, this.descriptor.defaults) as Record<string, Json>
    const {state} = this.#contextRequired()
    const held = await state.get('media-generations', this.#keyFor(call))
    if (held.value !== null) throw new Error('This media operation has a dispatch record; recover its original result')
    const body: Record<string, Json> = {model: this.descriptor.id, prompt: input.prompt!, ...(input.settings as Record<string, Json>)}
    const refs = [...(input.reference ? [input.reference] : []), ...(Array.isArray(input.references) ? input.references : [])]
    if (refs.length) body.input_references = await Promise.all(refs.map(value => this.#reference(value, call)))
    if (input.first_frame) body.frame_images = [
      {...await this.#reference(input.first_frame, call) as object, frame_type: 'first_frame'},
      ...(input.last_frame ? [{...await this.#reference(input.last_frame, call) as object, frame_type: 'last_frame'}] : []),
    ] as Json
    await this.authorize(); call.signal.throwIfAborted()
    await this.#write(call, {phase: 'dispatching'})
    const video = this.descriptor.operation === 'video-generation'
    const receipt = await this.#request('POST', video ? '/videos' : '/images', call.signal, body)
    if (video) {
      if (!isObject(receipt) || !jobId(receipt.id)) throw new Error('Provider returned no valid original job ID; submission will not be repeated')
      await this.#write(call, {phase: 'submitted', job: receipt.id, receipt})
      return this.#observe(receipt.id, call)
    }
    // Retain the original acknowledged response before file admission. A storage
    // interruption can resume these bytes without another paid generation.
    const {file} = await retainFile(this.#contextRequired().content.retain!.bind(this.#contextRequired().content),
      (async function* () {yield Buffer.from(JSON.stringify(receipt))})(),
      {filename: 'image-response.json', mediaType: 'application/json'}, call.signal)
    await this.#write(call, {phase: 'received', receipt: file})
    return this.#images(receipt, call)
  }
  async #images(receipt: Json, call: Call): Promise<ToolResult> {
    const context = this.#contextRequired()
    if (!isObject(receipt) || !Array.isArray(receipt.data) || receipt.data.length !== 1) throw new Error('Expected one original image result')
    const image = receipt.data[0]
    if (!isObject(image) || typeof image.b64_json !== 'string' || image.b64_json.length > 44 * 1024 * 1024) throw new Error('Image bytes missing or oversized')
    validateBase64(image.b64_json)
    const bytes = Buffer.from(image.b64_json, 'base64')
    const mediaType = image.media_type
    if (typeof mediaType !== 'string' || !['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw new Error('Unsupported or unconfirmed image format')
    const {file, manifest} = await retainFile(context.content.retain!.bind(context.content), (async function* () {yield bytes})(),
      {mediaType, filename: 'image.' + (mediaType === 'image/jpeg' ? 'jpg' : mediaType.split('/')[1])}, call.signal)
    const {b64_json: _bytes, ...metadata} = image
    const original = {...receipt, data: [{...metadata, file}]}
    const completed: ToolResult = {isError: false, content: {file, bytes: manifest.bytes, mediaType, sha256: manifest.sha256,
      model: this.descriptor.id, receipt: original, ...(receipt.usage === undefined ? {} : {usage: receipt.usage})}}
    await this.#write(call, {phase: 'complete', result: completed as unknown as Json})
    return completed
  }
  async #observe(job: string, call: Call): Promise<ToolResult> {
    for (let poll = 0; poll < 60; poll++) {
      await this.authorize(); call.signal.throwIfAborted()
      let receipt: Json
      try {receipt = await this.#request('GET', '/videos/' + job, call.signal)}
      catch {call.signal.throwIfAborted(); return {...result('Reading the original video job failed; it was not resubmitted'), retry: {kind: 'transient', mode: 'recover'}}}
      if (!isObject(receipt) || receipt.id !== job || !['pending', 'in_progress', 'completed', 'failed'].includes(String(receipt.status)))
        throw new Error('Contradictory original video job observation')
      await this.#write(call, {phase: 'submitted', job, receipt})
      if (receipt.status === 'failed') {
        const failed: ToolResult = {isError: true, content: {message: 'The original video job failed', receipt,
          ...(receipt.usage === undefined ? {} : {usage: receipt.usage})}}
        await this.#write(call, {phase: 'complete', result: failed as unknown as Json}); return failed
      }
      if (receipt.status === 'completed') return this.#video(job, receipt, call)
      await this.#clock.wait(30000, call.signal)
    }
    return {...result('The original video job is still pending'), retry: {kind: 'transient', mode: 'recover'}}
  }
  async #video(job: string, receipt: Record<string, Json>, call: Call): Promise<ToolResult> {
    const context = this.#contextRequired()
    try {
      await this.authorize()
      const response = await this.#request('GET', '/videos/' + job + '/content', call.signal, undefined, true)
      const mediaType = response.headers.get('content-type') ?? ''
      try {
        if (!response.ok || !response.body || new MediaType(mediaType).essence !== 'video/mp4') throw new Error('Video download failed')
      } catch {await response.body?.cancel(); throw new Error('Video download failed')}
      const stream = response.body
      const source = async function* () {let bytes = 0; for await (const chunk of stream) {
        bytes += chunk.length; if (bytes > 256 * 1024 * 1024) throw new Error('Video exceeds the 256 MiB allowance'); yield chunk
      }}
      const {file, manifest} = await retainFile(context.content.retain!.bind(context.content), source(), {mediaType, filename: 'clip.mp4'}, call.signal)
      const completed: ToolResult = {isError: false, content: {file, bytes: manifest.bytes, mediaType: manifest.mediaType,
        sha256: manifest.sha256, model: this.descriptor.id, receipt, ...(receipt.usage === undefined ? {} : {usage: receipt.usage})}}
      await this.#write(call, {phase: 'complete', result: completed as unknown as Json}); return completed
    } catch {call.signal.throwIfAborted(); return {...result('Retaining the original video failed; recovery will collect the same job'), retry: {kind: 'transient', mode: 'recover'}}}
  }
  async recover(_args: unknown, call: Call): Promise<ToolResult | undefined> {
    const {state} = this.#contextRequired(), held = await state.get('media-generations', this.#keyFor(call))
    if (!isObject(held.value)) return undefined
    if (held.value.phase === 'complete') return held.value.result as unknown as ToolResult
    if (held.value.phase === 'received' && isObject(held.value.receipt) && typeof held.value.receipt.$ref === 'string' && call.memory) {
      const receipt = readFile(await call.memory.get(held.value.receipt.$ref))
      if (receipt.mediaType !== 'application/json' || receipt.bytes > 48 * 1024 * 1024) throw new Error('Invalid retained image response')
      const bytes = Buffer.concat(await Array.fromAsync(fileBytes(call.memory, receipt, 0, receipt.bytes, call.signal)))
      return this.#images(JSON.parse(bytes.toString('utf8')) as Json, call)
    }
    if (held.value.phase === 'submitted' && jobId(held.value.job)) {
      if (isObject(held.value.receipt) && held.value.receipt.status === 'completed') return this.#video(held.value.job, held.value.receipt, call)
      return this.#observe(held.value.job, call)
    }
    return undefined
  }
}
