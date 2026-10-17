import {constants} from 'node:buffer'
import {createHiggsfieldClient, APIError, AuthenticationError, BadInputError, NotEnoughCreditsError, ValidationError} from '@higgsfield/client/v2'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {MediaGenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {validateValue, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {StateValue} from '../../machine/history/state.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {BindingContext} from '../contracts.ts'
import {retainFile} from '../../machine/files.ts'
import {fastStart} from '../../utils/mp4.ts'
import {isObject} from '../../utils/object.ts'
import {MediaType} from '../../utils/media-type.ts'

export const endpoint = 'https://api.higgsfield.ai'
// The declared implementation version and the vendor SDK release are part of
// every Tool identity. Bump the version when execution behavior changes.
export const implementation = {component: 'higgsfield-media-v1',
  sdk: (JSON.parse(readFileSync(new URL('../../package.json', import.meta.resolve('@higgsfield/client/v2')), 'utf8')) as {version: string}).version}
type Call = Parameters<Tool['execute']>[1]
type Operation = {input: string; body: Record<string, Json>; intent: string; acceptanceUntil: number; claim: string;
  phase: 'dispatching' | 'submitted' | 'complete'; receipt?: Record<string, Json>; result?: Json}
const failure = (message: string, retry = false): ToolResult => ({isError: true, content: {message},
  ...(retry ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})})
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)

// Concrete vendor protocol only. Control owns attempts, State original intent,
// Content media bytes, and Higgsfield its external prepaid account allowance.
export class HiggsfieldMedia extends MediaGenerationResource {
  readonly definition: ToolDefinition
  readonly #credential: string
  readonly #context: BindingContext | undefined
  readonly #send: typeof fetch
  readonly #clock: Clock
  readonly #stop: AbortSignal
  readonly #running: Set<Promise<unknown>>
  readonly #endpoint: string
  constructor(descriptor: ModelDescriptor, credential: string, access: ModelAccess, context: BindingContext | undefined,
    send: typeof fetch, clock: Clock, stop: AbortSignal, running: Set<Promise<unknown>>, api = endpoint) {
    if (descriptor.operation !== 'image-generation' && descriptor.operation !== 'video-generation') throw new Error('Higgsfield requires a media descriptor')
    super(descriptor, access)
    this.#credential = credential; this.#context = context; this.#send = send; this.#clock = clock; this.#stop = stop; this.#running = running
    this.#endpoint = api
    this.definition = {name: descriptor.connection, description: `Generate ${descriptor.output_modalities.join('/')} with ${descriptor.id} using the separately funded Higgsfield developer account. External account credits are admitted by Higgsfield; Berry USD limits do not cap them. This profile accepts text and declared settings only. Local cancellation stops observation, not an accepted provider job.`, input: descriptor.input, output: {type: 'object'}}
  }
  override get unavailable() {return this.#context?.content.retain ? undefined : 'Higgsfield requires component Content and State access'}
  prepare(input: Json, defaults: Readonly<Record<string, Json>>): Json {
    validateValue(input, this.descriptor.input)
    if (!isObject(input) || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000) throw new Error('Higgsfield prompt must contain 1–8,000 characters')
    const settings = {...defaults, ...input.settings as object}
    validateValue(settings, this.descriptor.settings)
    return immutable({prompt: input.prompt, settings})
  }
  #storage(): BindingContext {
    if (!this.#context?.content.retain) throw new Error(this.unavailable)
    return this.#context
  }
  #key(call: Call) {return address({identity: this.identity, model: this.id, operation: call.attempt?.id ?? call.id})}
  async #save(call: Call, prior: StateValue, value: Operation): Promise<StateValue> {
    const {state} = this.#storage(), json = immutable(value) as Json
    try {return await state.set('media-generations', this.#key(call), prior.version, json)}
    catch (error) {
      // Only our byte-identical write can confirm a lost admission response.
      const current = await state.get('media-generations', this.#key(call))
      if (address(current.value) === address(json)) return current
      throw error
    }
  }
  #track(call: Call, work: (call: Call) => Promise<ToolResult | undefined>) {
    const signal = AbortSignal.any([call.signal, this.#stop])
    const pending = Promise.resolve().then(() => {signal.throwIfAborted(); return work({...call, signal})})
    this.#running.add(pending)
    return pending.finally(() => this.#running.delete(pending))
  }
  execute(args: unknown, call: Call): Promise<ToolResult> {
    return this.#track(call, async call => {
      const input = this.prepare(args as Json, this.descriptor.defaults) as {prompt: string; settings: Record<string, Json>}
      const prior = await this.#storage().state.get('media-generations', this.#key(call))
      if (prior.value !== null) return failure('The original Higgsfield operation is already retained; use its recovery')
      await this.authorize(); call.signal.throwIfAborted()
      const op: Operation = immutable({input: address(input), body: {prompt: input.prompt, ...input.settings}, intent: randomUUID(),
        acceptanceUntil: this.#clock.now() + 15 * 60000, claim: randomUUID(), phase: 'dispatching'})
      const held = await this.#save(call, prior, op)
      return this.#submit(op, held, call)
    }) as Promise<ToolResult>
  }
  async #submit(op: Operation, held: StateValue, call: Call): Promise<ToolResult> {
    await this.authorize(); call.signal.throwIfAborted()
    if (this.#clock.now() >= op.acceptanceUntil) return failure('Original acceptance recovery window ended; provider outcome remains unconfirmed')
    // No global config, polling or retry loop in the vendor SDK. The published
    // SDK has no AbortSignal: join its bounded request before component cleanup.
    const client = createHiggsfieldClient({credentials: this.#credential, baseURL: this.#endpoint,
      timeout: 10000, maxRetries: 0, headers: {'Idempotency-Key': op.intent}})
    let response: unknown
    try {response = await client.subscribe(this.descriptor.id, {input: op.body, withPolling: false})}
    catch (error) {
      call.signal.throwIfAborted()
      const refused = error instanceof AuthenticationError || error instanceof BadInputError || error instanceof NotEnoughCreditsError || error instanceof ValidationError
        || error instanceof APIError && [401, 403, 404, 422].includes(error.statusCode ?? 0)
      // Never expose SDK errors: Axios can retain credential-bearing requests.
      return failure(refused ? 'Higgsfield refused the original request. Review account access and parameters.'
        : 'Higgsfield submission acknowledgement is unavailable; recover with the retained idempotency key and exact body.', !refused)
    }
    const receipt = this.#receipt(response)
    this.#requestURL(receipt.status_url, receipt.request_id as string, 'status')
    this.#requestURL(receipt.cancel_url, receipt.request_id as string, 'cancel')
    const submitted: Operation = {...op, phase: 'submitted', receipt}
    held = await this.#save(call, held, submitted)
    call.signal.throwIfAborted()
    // An idempotency replay is only an acceptance receipt, even if it says queued.
    return this.#observe(submitted, held, call)
  }
  #receipt(value: unknown): Record<string, Json> {
    if (!isObject(value) || !uuid(value.request_id) || !['queued', 'in_progress', 'completed', 'failed', 'nsfw', 'canceled'].includes(String(value.status))
      || Buffer.byteLength(JSON.stringify(value)) > 65536) throw new Error('Invalid or oversized Higgsfield receipt; original effects remain unconfirmed')
    return immutable(value) as Record<string, Json>
  }
  #requestURL(value: unknown, id: string, action: 'status' | 'cancel'): string {
    if (typeof value !== 'string') throw new Error('Higgsfield receipt omits its original operation URL')
    const url = new URL(value)
    if (url.origin !== this.#endpoint || url.pathname !== `/requests/${id}/${action}` || url.search || url.hash || url.username || url.password)
      throw new Error('Higgsfield operation URL leaves its original account endpoint')
    return url.href
  }
  async #status(op: Operation, call: Call): Promise<Record<string, Json>> {
    await this.authorize(); call.signal.throwIfAborted()
    const url = this.#requestURL(op.receipt!.status_url, op.receipt!.request_id as string, 'status')
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(15000)])
    const response = await this.#send(url, {signal, redirect: 'error', headers: {authorization: 'Key ' + this.#credential}})
    if (!response.ok || !response.body) {await response.body?.cancel(); throw new APIError('Original job observation unavailable', response.status)}
    const chunks: Uint8Array[] = []; let bytes = 0
    for await (const chunk of response.body) {bytes += chunk.length; if (bytes > 65536) throw new Error('Oversized status response'); chunks.push(chunk)}
    const receipt = this.#receipt(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (receipt.request_id !== op.receipt!.request_id) throw new Error('Different Higgsfield operation returned')
    return receipt
  }
  async #observe(op: Operation, held: StateValue, call: Call): Promise<ToolResult> {
    for (let observation = 0; observation < 60; observation++) {
      let receipt: Record<string, Json>
      try {receipt = await this.#status(op, call)}
      catch (error) {
        call.signal.throwIfAborted()
        const refused = error instanceof APIError && [400, 401, 403, 404, 422].includes(error.statusCode ?? 0)
        return failure('Original Higgsfield job observation failed; no replacement was submitted', !refused)
      }
      op = {...op, receipt: {...receipt, status_url: op.receipt!.status_url!, cancel_url: op.receipt!.cancel_url!}}
      held = await this.#save(call, held, op)
      if (['failed', 'nsfw', 'canceled'].includes(String(receipt.status))) {
        const result: ToolResult = {isError: true, content: {message: 'Higgsfield confirmed the original terminal outcome', receipt,
          accounting: {funding: 'account-quota', status: 'provider-refund-documented'}}}
        await this.#save(call, held, {...op, phase: 'complete', result: result as unknown as Json}); return result
      }
      if (receipt.status === 'completed') return this.#retain(op, held, call)
      await this.#clock.wait(Math.min(10000, 2000 * (observation + 1)), call.signal)
    }
    return failure('The original Higgsfield job is still pending', true)
  }
  async #retain(op: Operation, held: StateValue, call: Call): Promise<ToolResult> {
    const receipt = op.receipt!, outputs = this.descriptor.operation === 'image-generation' ? receipt.images : [receipt.video]
    if (!Array.isArray(outputs) || !outputs.length || outputs.length > 4) return failure('Original media output is missing or outside the declared profile')
    try {
      const files: Json[] = []
      for (const output of outputs) {
        await this.authorize(); call.signal.throwIfAborted()
        if (!isObject(output) || typeof output.url !== 'string') throw new Error('Missing media URL')
        const url = new URL(output.url)
        if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Invalid output destination')
        const signal = AbortSignal.any([call.signal, AbortSignal.timeout(60000)])
        const response = await this.#send(url, {signal, redirect: 'error', credentials: 'omit'})
        const mediaType = response.headers.get('content-type') ?? ''
        const allowed = this.descriptor.operation === 'image-generation' ? ['image/png', 'image/jpeg', 'image/webp'] : ['video/mp4']
        let mime: MediaType
        try {
          mime = new MediaType(mediaType)
          if (!response.ok || !response.body || !allowed.includes(mime.essence)) throw new Error('Unsupported output response')
        } catch {await response.body?.cancel(); throw new Error('Unsupported output response')}
        const chunks: Uint8Array[] = []
        let bytes = 0
        for await (const chunk of response.body) {
          // A video is reordered whole to play while it downloads; one buffer holds it.
          signal.throwIfAborted(); bytes += chunk.length; if (bytes > constants.MAX_LENGTH) throw new Error('Output exceeds what one buffer holds'); chunks.push(chunk)
        }
        // A video is kept ready to play while it downloads, its streams unchanged.
        const media = mime.essence === 'video/mp4' ? fastStart(Buffer.concat(chunks)) : Buffer.concat(chunks)
        const {file, manifest} = await retainFile(this.#storage().content.retain!.bind(this.#storage().content), (async function* () {yield media})(),
          {mediaType, filename: `higgsfield-${files.length + 1}.${mime.essence === 'image/jpeg' ? 'jpg' : mime.subtype}`}, signal)
        files.push({file, bytes: manifest.bytes, mediaType, sha256: manifest.sha256})
      }
      const result: ToolResult = {isError: false, content: {files, ...(files.length === 1 ? files[0] as object : {}), model: this.descriptor.id,
        receipt, accounting: {funding: 'account-quota', provider: 'Higgsfield developer account', charge: 'not reported'}}}
      await this.#save(call, held, {...op, phase: 'complete', result: result as unknown as Json}); return result
    } catch { call.signal.throwIfAborted(); return failure('Retaining original Higgsfield media failed; recovery collects the same result', true)}
  }
  recover(args: unknown, call: Call): Promise<ToolResult | undefined> {
    return this.#track(call, async call => {
      const input = this.prepare(args as Json, this.descriptor.defaults)
      const held = await this.#storage().state.get('media-generations', this.#key(call))
      if (held.value === null) return undefined
      const op = held.value as unknown as Operation
      if (op.input !== address(input)) return failure('Recovery input differs from the retained generation intent')
      if (op.phase === 'complete') return op.result as unknown as ToolResult
      await this.authorize(); call.signal.throwIfAborted()
      const claimed = {...op, claim: randomUUID()}, current = await this.#save(call, held, claimed)
      if (op.phase === 'dispatching') return this.#submit(claimed, current, call)
      if (op.phase === 'submitted') return op.receipt?.status === 'completed' ? this.#retain(claimed, current, call) : this.#observe(claimed, current, call)
      return failure('Unsupported retained Higgsfield operation')
    })
  }
}
