import {resultObject} from '../../../runtime/linking/contract.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {Content} from '../../../runtime/memory/content.ts'
import {referenceSchema, type Reference} from '../../../runtime/memory/reference.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {OriginalCall, InvocationContext} from '../../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../../runtime/control/outcome.ts'
import {isObject} from '../../../utils/object.ts'
import type {Logger} from '../../../utils/log.ts'
import type {ModelAccess} from '../access.ts'
import {fundingRefused, type ModelFunding} from '../funding.ts'
import {mediaRequirements, type MediaProfile} from './catalog.ts'
import {GeminiMediaProvider, interactionId, type MediaRequest} from './provider.ts'
import {mediaOutput} from './output.ts'
import {mediaUsage} from './usage.ts'
import collectInput from './collect.schema.json' with {type: 'json'}

type Operation = keyof typeof mediaRequirements
type Input = Readonly<{operationId: string; model: string; prompt: string; seconds?: number; reference?: Reference}>
const operationId = (id: string) => new Content({call: id}, 8192).ref
const receipt = (operationId: string): Outcome => ({status: 'completed', value: {operationId}})
const numberOfSeconds = {type: 'integer', minimum: 3, maximum: 15} as const
const requestId = collectInput.properties.operationId

export function geminiMediaBinding(operation: Operation, id: string, mediaCatalog: ReadonlyMap<string, MediaProfile>, access: ModelAccess, send: typeof fetch,
  log?: Logger, funding?: (row: Readonly<Record<string, unknown>>) => ModelFunding): BindingDefinition {
  const scope = new Content({provider: 'gemini-media', credential: access.identity, models: [...mediaCatalog.values()]}, 8192).ref
  const provider = new GeminiMediaProvider(access, send)
  const generate = operation === 'generate'
  const read = async (ctx: InvocationContext, key: string) => ctx.ownedState!(key, entry => ({result: entry.value}))
  async function save(ctx: InvocationContext, key: string, value: Value) {
    return ctx.ownedState!(key, entry => isObject(entry.value) && entry.value.outcome
      ? {result: entry.value} : {result: value, replacement: value})
  }
  async function video(interaction: string, model: string, signal: AbortSignal) {
    for (;;) {
      const response = await provider.request(interaction, signal)
      if (response.id !== interaction || response.model !== model) throw new Error('Gemini interaction changed identity')
      if (response.status !== 'queued' && response.status !== 'in_progress') return response
      await delay(3000, undefined, {signal})
    }
  }
  async function execute(ctx: InvocationContext): Promise<Outcome> {
    if (!ctx.ownedState) throw new Error('Gemini media requires scoped Session State')
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(300000)])
    if (generate) {
      const {model, prompt, seconds, reference, operationId: key} = ctx.input as Input, profile = mediaCatalog.get(model)
      if (!profile || (profile.kind !== 'clip' && seconds !== undefined) || (profile.kind === 'music' && reference)) throw new Error('Unsupported Gemini media parameters')
      let image: MediaRequest['image']
      if (reference) {
        const source = await ctx.content.open(reference.$ref, signal)
        if (!['image/jpeg', 'image/png'].includes(source.mediaType) || source.bytes > 8 * 1024 * 1024) throw new Error('Expected a bounded PNG or JPEG reference')
        image = {mimeType: source.mediaType, data: Buffer.concat(await Array.fromAsync(source.read(0, source.bytes, signal))).toString('base64')}
      }
      using reservations = new DisposableStack()
      const admit = funding?.(profile)
      let started = false, refused = false
      const fundingState: {receipt?: NonNullable<Awaited<ReturnType<ModelFunding>>>} = {}
      try {
        let response = await provider.request({profile, prompt, seconds: seconds ?? 6, ...(image && {image})}, signal, async () => {
          await ctx.ownedState!(key, entry => {
            if (entry.version) throw new Error('Original media submission already recorded')
            return {result: null, replacement: {model, original: ctx.id}}
          })
          if (admit) {
            const charge = await admit(ctx)
            if (!charge) {refused = true; throw new Error(fundingRefused.value.error)}
            fundingState.receipt = reservations.use(charge)
          }
          started = true
          log?.emit('trace', 'media.submit', {callId: ctx.id})
        })
        let interaction: string | undefined
        if (profile.kind === 'clip') {
          if (!interactionId(response.id) || response.model !== model) throw new Error('Missing original Gemini video identity')
          interaction = response.id
          await save(ctx, key, {original: ctx.id, model, interaction})
          response = await video(interaction, model, signal)
        }
        const outcome = await mediaOutput(profile.kind, model, key, response, ctx)
        await save(ctx, key, {original: ctx.id, model, ...(interaction && {interaction}), outcome})
        // Settlement failure leaves the original reservation outstanding. The
        // confirmed provider result and its file grants already belong to this call.
        try {await fundingState.receipt?.settle(mediaUsage(profile.kind, response, outcome.status === 'completed'))}
        catch {log?.emit('error', 'media.settlement-failed', {callId: ctx.id, outcome: 'unknown'})}
        return outcome
      } catch (error) {
        if (refused) return fundingRefused
        return {status: started ? 'unknown' : 'failed', value: {operationId: key, error: failure(error)}}
      }
    }
    const {operationId: key} = ctx.input as {operationId: string}
    const job = await read(ctx, key)
    if (!isObject(job) || typeof job.model !== 'string') throw new Error('Media operation is outside this session or credential')
    if (job.outcome && !job.interaction) throw new Error('This generation completed in the original call')
    const {interaction, model} = job
    if (!interactionId(interaction)) return {status: 'unknown', value: {operationId: key, error: 'Original submission is unconfirmed'}}
    try {
      const result = await video(interaction, model, signal)
      const outcome = await mediaOutput('clip', model, key, result, ctx)
      await save(ctx, operationId(ctx.id), {original: ctx.id, model, outcome})
      return outcome
    } catch (error) {
      return {status: 'unknown', value: {operationId: key, error: failure(error)}}
    }
  }
  return {id, body: {operation, scope}, description: generate ? 'Submit one Gemini media generation using the selected operator key.' : 'Collect the original Gemini media from this session.',
    output: generate ? resultObject({operationId: requestId}) : resultObject({operationId: requestId, files: {type: 'array'}}),
    input: generate ? {type: 'object', additionalProperties: false, required: ['operationId', 'model', 'prompt'], properties: {operationId: requestId,
      model: {enum: [...mediaCatalog.keys()]}, prompt: {type: 'string', minLength: 1, maxLength: 16384}, seconds: numberOfSeconds, reference: referenceSchema}}
    : collectInput,
    imports: {'content_retain': 'content_retain'}, executor: {stateScope: scope,
      execute: ctx => execute(ctx).catch((error): Outcome => ({status: 'failed', value: failure(error)})),
      async lookup(callId: string, input: Value, signal: AbortSignal, original: OriginalCall) {
        signal.throwIfAborted()
        const key = generate ? (input as Input).operationId : operationId(callId)
        const job = await original.readState?.(key)
        if (!isObject(job) || job.original !== callId) return null
        if (job.outcome) return job.outcome as Outcome
        return generate && interactionId(job.interaction) ? receipt(key) : null
      },
    }}
}
