import {readFileSync} from 'node:fs'
import {setTimeout} from 'node:timers/promises'
import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {ModelCredential} from '../models/credential.ts'
import {address} from '../../machine/memory/value.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool} from '../../machine/control/tool.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import {fileBytes, readFile, retainFile} from '../../machine/files.ts'
import {isObject} from '../../utils/object.ts'
import {MediaProvider, models, tariffs, pricing, clipOperation, type Kind, type MediaInput} from './provider.mjs'

const implementation = address(['component.ts', 'provider.mjs', 'models.yaml'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8'))
  .concat(readFileSync(new URL('../../package.json', import.meta.resolve('@google/genai')), 'utf8')))
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({type: 'object', properties, required, additionalProperties: false})
const ref = object({$ref: {type: 'string'}})

// Existing Component owns its configured access and active calls. These finite
// Tools need no new resource family, scheduler, job store or model registry.
export class GeminiMediaComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'gemini-media', revision: '2', dependencies: [],
    capabilities: ['{id}.image', '{id}.clip', '{id}.music', '{id}.collect'],
    credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['GEMINI_API_KEY', 'GOOGLE_API_KEY']}],
    configuration: {...ModelCredential.configuration, required: ['secret']},
    presentation: {name: 'Gemini Media', description: 'Finite image, video and music generation with original job recovery and shared Usage accounting.', publisher: 'Berry', version: '2', family: 'model-provider'}}
  readonly #credential: ModelCredential
  readonly #lifetime = new AbortController()
  readonly #running = new Set<Promise<unknown>>()
  constructor(host: ComponentHost, record: ComponentRecord) {
    super(record.id)
    this.#credential = new ModelCredential(this.id, host, record)
  }
  async start(): Promise<ComponentContribution> {
    await this.#credential.open()
    const selected = this.#credential.resolve(undefined)
    if (!selected) throw new Error('Gemini Media requires an explicitly configured credential')
    const version = address({implementation, id: this.id, credential: selected.version})
    return {bind: ({content, state}) => {
      if (!content.retain) throw new Error('Gemini Media requires incremental Content retention')
      const retain = content.retain.bind(content)
      const provider = new MediaProvider({state, retain, credential: async () => {
        this.#lifetime.signal.throwIfAborted(); await this.#credential.authorize(selected); return selected
      }, wait: (milliseconds, signal) => setTimeout(milliseconds, undefined, {signal}),
      saveBytes: async (source, metadata, signal) => {
        const {file, manifest} = await retainFile(retain, source, metadata, signal)
        return {file, bytes: manifest.bytes, mediaType: manifest.mediaType, sha256: manifest.sha256}
      }})
      const track = <T>(operation: (call: Parameters<Tool['execute']>[1]) => Promise<T>, original: Parameters<Tool['execute']>[1]): Promise<T> => {
        const call = {...original, signal: AbortSignal.any([original.signal, this.#lifetime.signal])}
        const pending = Promise.resolve().then(() => {call.signal.throwIfAborted(); return operation(call)})
        this.#running.add(pending)
        return pending.finally(() => this.#running.delete(pending))
      }
      const image = async (input: MediaInput, call: Parameters<Tool['execute']>[1]) => {
        if (!input.reference) return undefined
        if (!call.memory) throw new Error('Image reference requires admitted call operands')
        const manifest = readFile(await call.memory.get(input.reference.$ref))
        if (!['image/png', 'image/jpeg'].includes(manifest.mediaType) || manifest.bytes > 4 * 1024 * 1024)
          throw new Error('Reference image exceeds the PNG/JPEG 4 MiB profile')
        const bytes = Buffer.concat(await Array.fromAsync(fileBytes(call.memory, manifest, 0, manifest.bytes, call.signal)))
        return {mimeType: manifest.mediaType, data: bytes.toString('base64')}
      }
      const validate = (kind: Kind, input: unknown): MediaInput => {
        if (!isObject(input) || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 8000)
          throw new Error('Creative prompt must contain 1–8,000 characters')
        if (kind === 'clip' && ![4, 6, 8].includes(Number(input.seconds))) throw new Error('Video duration must be 4, 6 or 8 seconds')
        return input as MediaInput
      }
      const bindings: Binding[] = (['image', 'clip', 'music'] as const).map(kind => {
        const name = this.id + '.' + kind
        return {id: name, version, tool: {
          definition: {name, description: `Generate one ${kind} with ${models[kind]}. The machine handles qualified temporary failures and original-job observation. Local cancellation does not establish remote cancellation or zero cost.`,
            input: object({prompt: {type: 'string'}, ...(kind === 'music' ? {} : {reference: ref}), ...(kind === 'clip' ? {seconds: {type: 'integer', enum: [4, 6, 8]} as Schema} : {})}, kind === 'clip' ? ['prompt', 'seconds'] : ['prompt']), output: {type: 'object'}},
          metering: {descriptor: {currency: 'USD', ...pricing, rates: tariffs[kind], ...(kind === 'clip' ? {reservation: 'ceiling' as const} : {})}, estimate: args => {
            const input = validate(kind, args)
            if (kind === 'clip') return {seconds: String(input.seconds)}
            if (kind === 'music') return {songs: '1'}
            return {input: '16000', text: '8192', image: '8192'}
          }, measure: result => {
            const billing = isObject(result.content) ? result.content.billing : undefined
            if (!isObject(billing) || billing.receipt === undefined) return undefined
            if (isObject(billing.quantities) && billing.ceiling === undefined)
              return {quantities: billing.quantities as Record<string, string>, evidence: billing.receipt}
            if (isObject(billing.ceiling) && billing.quantities === undefined)
              return {ceiling: billing.ceiling as Record<string, string>, evidence: billing.receipt}
            return undefined
          }},
          execute: (args, original) => track(async call => {const input = validate(kind, args); return provider.execute(kind, input, call, await image(input, call))}, original),
          recover: (args, original) => track(call => provider.recover(kind, validate(kind, args), call), original),
        }}
      })
      const name = this.id + '.collect'
      const collect: Tool['execute'] = (args, original) => track(async call => {
          if (!call.memory) throw new Error('Collection requires an admitted job operand')
          const job = await call.memory.get((args as {job: {$ref: string}}).job.$ref)
          if (!isObject(job) || job.kind !== 'clip' || !clipOperation(job.operation) || !isObject(job.input)) throw new Error('Unsupported original job record')
          const input = validate('clip', job.input)
          const result = job.phase === 'complete' && isObject(job.result)
            ? job.result as unknown as Awaited<ReturnType<Tool['execute']>> : await provider.observeClip(input, call, job.operation)
          // Collection can re-observe an existing operation, never request a
          // replacement for a known failed generation.
          return result.retry && result.retry.mode !== 'recover' ? {isError: result.isError, content: result.content} : result
        }, original)
      bindings.push({id: name, version, tool: {definition: {name, description: 'Collect an explicitly retained original video job through this exact account. No generation submission or reconciliation of the original charge.', input: object({job: ref}), output: {type: 'object'}},
        execute: collect, recover: collect}})
      return {value: {bindings}}
    }}
  }
  override async close(): Promise<void> {this.#lifetime.abort(); await Promise.allSettled(this.#running); this.#credential.close()}
}
