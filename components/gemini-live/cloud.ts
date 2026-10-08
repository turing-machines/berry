import {GatewayClient, type SessionProfile} from '@berry/cloud-client/gateway'
import {openLive, type LiveConnection} from '@berry/cloud-client/live'
import type {SessionDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelAccess} from '../../machine/models/resource.ts'
import type {SessionInput} from '../../machine/models/session.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import type {ComponentContent} from '../contracts.ts'
import {cloudSubmission} from '../../adapters/models/cloud-operation.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {geminiLiveDescriptor} from './component.ts'
import {GeminiLiveResource} from './resource.ts'
import type {GeminiConnectionFactory, GeminiMessage} from './connection.ts'

export type CloudLiveAccess = Readonly<{origin: string; enrollmentId: string; credential(signal: AbortSignal): Promise<string>}>

/** Project the published funded limits onto the same YAML-defined Gemini protocol. */
export function cloudSessionDescriptor(provider: string, profile: SessionProfile, origin: string, observedAt: string): SessionDescriptor {
  const base = geminiLiveDescriptor(provider, 'conversation')
  const {budget: _budget, ...session} = base.session
  return {...base, connection: `${provider}-${profile.revision.slice(7)}`, version: profile.revision,
    id: profile.model, context_length: profile.contextTokens, max_output_tokens: profile.outputTokens,
    funding: 'account-quota', tools: profile.tools, tool_choice: profile.tools ? ['auto', 'none'] : [], pricing: null,
    source: origin + '/api/device/models', observed_at: observedAt,
    // Supplier input/inference retains its original deadline. Local cleanup may
    // drain the existing 2 MiB PCM ring (under 44 seconds) after a complete turn.
    session: {...session, max_duration_ms: (profile.maxDurationSeconds + 60) * 1000, max_responses: profile.maxTurns},
    input_audio: {...base.input_audio!, max_samples: profile.maxDurationSeconds * 48000},
    defaults: {...base.defaults, max_output_tokens: Math.min(1024, profile.outputTokens)},
    settings: {...base.settings, properties: {...base.settings.properties,
      max_output_tokens: {type: 'integer', minimum: 1, maximum: profile.outputTokens}}}}
}

/** Same Gemini semantics and media owner; Cloud owns the actual supplier context and funding. */
export class CloudGeminiLiveResource extends GeminiLiveResource {
  readonly #profile: SessionProfile
  readonly #active: boolean
  constructor(descriptor: SessionDescriptor, profile: SessionProfile, account: CloudLiveAccess,
    clock: Clock, content: ComponentContent, access: ModelAccess, active: boolean) {
    super(descriptor, cloudConnection(account, profile), clock, content, access)
    this.#profile = profile; this.#active = active
  }
  override get unavailable() {
    return this.#active ? undefined : 'This Cloud session profile is unavailable. Restore the original access or explicitly select a current profile; sessions are never replayed.'
  }
  override get admission(): Json {
    return {funding: 'current-account-period', inputReservation: this.#profile.reservation ?? 'reported-session-tokens-v1',
      maximumTokens: (this.#profile.contextTokens + this.#profile.outputTokens) * this.#profile.maxTurns,
      ...(this.#profile.reservation === 'bounded-session-tokens-v1' ? {
        minimumCustomerTokens: this.#profile.minimumCustomerTokens!, maximumCustomerTokens: this.#profile.maximumCustomerTokens!,
        maximumCompanyTokens: this.#profile.maximumCompanyTokens!,
      } : {}),
      unreported: 'company', recovery: 'Inspect the original operation; no reconnection or replay after loss.'}
  }
  override prepare(input: SessionInput, settings: Readonly<Record<string, Json>>): Json {
    if (this.unavailable) throw new Error(this.unavailable)
    if (input.tools.length && !this.#profile.tools) throw new Error('This Cloud profile does not admit tools')
    return super.prepare(input, settings)
  }
}

function cloudConnection(account: CloudLiveAccess, profile: SessionProfile): GeminiConnectionFactory {
  return (prepared, _config, callbacks, signal, context) => {
    if (!context?.callId) throw new Error('Cloud sessions require their original admitted machine call')
    const request = cloudSubmission(context.callId, {serviceRevision: profile.revision, input: encode(prepared)})
    const stop = new AbortController(), lifetime = AbortSignal.any([signal, stop.signal])
    let peer: LiveConnection | undefined, closing: Promise<void> | undefined, tail = Promise.resolve(), queued = 0, bytes = 0
    let financial: Json = null, failed = false, remoteEnded = false
    const processed = new Map<number, ReturnType<typeof Promise.withResolvers<void>>>()
    const fail = () => {if (!failed && !closing && !remoteEnded) {failed = true; callbacks.failed()}}
    const opened = openLive(account.origin, account.enrollmentId, account.credential, request, lifetime)
    const received = (async () => {
      try {
        peer = await opened
        for (;;) {
          const raw = await peer.receive(lifetime)
          if (!raw) break
          const message = readMessage(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw)))
          if (message === 'closed') break
          if (message.kind === 'ended') remoteEnded = true
          if (message.kind === 'event' || message.kind === 'retired') {
            if (processed.has(message.id) || processed.size >= 32) throw new Error('Cloud event delivery allowance exceeded')
            processed.set(message.id, Promise.withResolvers<void>())
          }
          callbacks.message(message)
        }
        // Already observed final frames may still be awaiting Content admission.
        await Promise.race([Promise.all([callbacks.drain(), ...[...processed.values()].map(item => item.promise)]),
          new Promise<void>(resolve => {const timer = setTimeout(resolve, 5000); timer.unref()})])
      } catch {fail()}
      finally {callbacks.closed()}
    })()
    return {
      // 640 ms of ten-millisecond PCM frames bounds memory without turning an
      // ordinary inter-region RTT into a sixteen-frame stop-and-wait bottleneck.
      kind: 'cloud', inputWindow: 64,
      get observation() {return {transport: 'berry-cloud-gemini-live-v1', operation: request.id,
        enrollment: account.enrollmentId, service_revision: profile.revision, financial}},
      send(value) {
        if (isObject(value) && value.kind === 'ack' && typeof value.id === 'number') {
          processed.get(value.id)?.resolve(); processed.delete(value.id)
          if (peer?.signal.aborted || closing) return
        }
        if (closing || lifetime.aborted) throw new Error('Original Cloud connection is closed')
        const encoded = Buffer.from(encode(value))
        if (++queued > 96 || (bytes += encoded.length) > 1048576 || encoded.length > 65536) {
          stop.abort(); fail(); throw new Error('Cloud send allowance exhausted')
        }
        tail = tail.then(async () => {await (await opened).send(encoded, lifetime)})
          .catch(() => fail()).finally(() => {queued--; bytes -= encoded.length})
      },
      close() {
        return closing ??= (async () => {
          try {
            await tail
            if (peer && !peer.signal.aborted && !lifetime.aborted) {
              await peer.send(Buffer.from('{"kind":"close"}'), AbortSignal.timeout(1000))
              await Promise.race([received, new Promise<void>(resolve => {const timer = setTimeout(resolve, 2000); timer.unref()})])
            }
          } catch { /* Local release still joins. Missing remote cost stays unknown. */ }
          finally {stop.abort(); await opened.then(connection => connection.close(), () => {}); await received}
          try {
            const page = await new GatewayClient(account.origin, account.enrollmentId, account.credential).inspect(request, 0, AbortSignal.timeout(3000))
            financial = {phase: page.phase, lines: page.lines as unknown as Json, coverage: page.coverage as unknown as Json ?? null}
          } catch { /* Read-only observation cannot invent a settlement or authorize another dispatch. */ }
        })()
      },
    }
  }
}

function readMessage(value: unknown): GeminiMessage | 'closed' {
  if (!isObject(value)) throw new Error('Invalid Cloud Live frame')
  const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  if (value.kind === 'closed' && hasKeys(value, ['kind'])) return 'closed'
  if (value.kind === 'ready' && hasKeys(value, ['kind', 'generation']) && integer(value.generation) && Number(value.generation) <= 4
    || value.kind === 'submitted' && hasKeys(value, ['kind', 'id']) && integer(value.id)
    || value.kind === 'ended' && hasKeys(value, ['kind', 'reason']) && ['duration', 'quota', 'response-limit'].includes(String(value.reason))
    || value.kind === 'failure' && hasKeys(value, ['kind', 'reason']) && typeof value.reason === 'string' && value.reason.length <= 1024
    || ['event', 'retired'].includes(String(value.kind)) && hasKeys(value, ['kind', 'id', 'generation', 'value'])
      && integer(value.id) && integer(value.generation) && Number(value.generation) <= 4 && isObject(value.value)) return value as GeminiMessage
  throw new Error('Invalid Cloud Live frame')
}
