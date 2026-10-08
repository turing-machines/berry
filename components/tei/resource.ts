import OpenAI from 'openai'
import {EmbeddingResource, type ModelAccess} from '../../machine/models/resource.ts'
import {embeddingInputSchema, prepareEmbeddingInput, validateEmbeddingVectors, type EmbeddingInput} from '../../machine/models/embedding.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import {readTEIConfiguration, teiDescriptor, type TEIConfiguration} from './configuration.ts'

// This owner borrows one endpoint. The SDK implements the provider protocol;
// the component boundary fences custody, redirects, size, lifetime and retries.
export class TEIEmbeddingResource extends EmbeddingResource {
  readonly definition
  readonly #configuration: TEIConfiguration
  readonly #client: OpenAI
  readonly #signal: AbortSignal
  constructor(component: string, configuration: TEIConfiguration, credential: string | undefined,
    access: ModelAccess & {signal: AbortSignal}, send: typeof fetch = fetch) {
    const selected = readTEIConfiguration(configuration)
    super(teiDescriptor(component, selected), {identity: address({implementation: 'tei-embeddings', endpoint: selected.url, access: access.identity}),
      authorize: async () => {access.signal.throwIfAborted(); await access.authorize?.()}})
    this.#configuration = selected; this.#signal = access.signal
    this.definition = immutable({name: this.id, description: 'Embed a bounded batch of original text into the exact declared vector space. Retain space with every index, use document for indexed texts and query for search input. Inspect the descriptor before first use. Success returns space, purpose, vectors in input order, original server/response observations and usage. A changed space requires explicit re-embedding; dimensions alone do not establish compatibility. No automatic truncation, splitting, fallback or retry.', input: embeddingInputSchema})
    // The SDK requires a nonempty key at construction. For anonymous TEI the
    // sentinel never reaches the wire; ambient SDK headers are not authority.
    this.#client = new OpenAI({apiKey: credential ?? 'unauthenticated', adminAPIKey: null, organization: null, project: null,
      defaultHeaders: credential === undefined ? {authorization: null, 'api-key': null} : undefined,
      baseURL: selected.url + '/v1', maxRetries: 0, timeout: 35000, logLevel: 'off',
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        if (![selected.url + '/info', selected.url + '/v1/embeddings'].includes(url.href))
          throw new Error('TEI SDK request left its selected endpoint')
        await this.authorize()
        const signal = AbortSignal.any([this.#signal, ...(init?.signal ? [init.signal] : [])]); signal.throwIfAborted()
        const supplied = new Headers(init?.headers), headers = new Headers()
        for (const name of ['accept', 'content-type']) {const value = supplied.get(name); if (value) headers.set(name, value)}
        if (credential !== undefined) {
          if (supplied.get('authorization') !== 'Bearer ' + credential) throw new Error('TEI SDK credential differs from the selected access')
          headers.set('authorization', supplied.get('authorization')!)
        }
        const response = await send(input, {...init, headers, signal, redirect: 'error'})
        const maximum = url.href === selected.url + '/info' ? 65536 : 67108864
        let bytes = 0
        const body = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({transform(chunk, controller) {
          bytes += chunk.byteLength
          if (bytes > maximum) throw new Error('TEI response exceeds its retained-response allowance')
          controller.enqueue(chunk)
        }}))
        return new Response(body ?? null, {status: response.status, statusText: response.statusText, headers: response.headers})
      }})
  }
  prepare(input: EmbeddingInput, settings: Readonly<Record<string, Json>>): Json {
    validateValue(settings, this.descriptor.settings)
    return prepareEmbeddingInput(input, this.descriptor.embedding)
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    const input = this.prepare(args as EmbeddingInput, this.descriptor.defaults) as EmbeddingInput
    const signal = AbortSignal.any([call.signal, this.#signal]), model = this.#configuration.model
    signal.throwIfAborted()
    let info: Json
    try {
      const observed = await this.#client.get<unknown>(this.#configuration.url + '/info', {signal})
      info = immutable(isObject(observed) ? {...observed} : observed) as Json
    }
    catch {throw new Error('TEI server description was not observed; no embedding inference was submitted')}
    if (!isObject(info) || info.model_id !== model.id || info.model_sha !== model.revision
      || info.version !== model.runtime_version || info.sha !== model.runtime_revision || info.model_dtype !== model.dtype
      || !isObject(info.model_type) || !isObject(info.model_type.embedding) || info.model_type.embedding.pooling !== model.pooling
      || info.auto_truncate !== false || typeof info.served_model_name !== 'string' || !info.served_model_name
      || typeof info.max_client_batch_size !== 'number' || !Number.isSafeInteger(info.max_client_batch_size) || info.max_client_batch_size < input.texts.length)
      return {isError: true, content: {error: {type: 'tei_configuration_changed',
        message: 'The observed TEI revision, pipeline or capacity differs from the installed declaration. No embedding inference was submitted. Review the endpoint and retained index before selecting a new configuration.'}, phase: 'before_inference', observation: info}}
    const prefix = input.purpose === 'query' ? model.query_prefix : model.document_prefix
    let response: Json
    try {
      const observed: unknown = await this.#client.embeddings.create({model: info.served_model_name,
        input: input.texts.map(text => prefix + text), dimensions: model.dimensions, encoding_format: 'float'}, {signal})
      response = immutable(isObject(observed) ? {...observed} : observed) as Json
    } catch {throw new Error('TEI embedding response was not observed; inference may have run. No request was replayed')}
    // Preserve the original returned observation even when semantic validation
    // fails. Valid reported usage can still settle the original dispatch.
    try {
      if (!isObject(response) || response.object !== 'list' || response.model !== info.served_model_name || !Array.isArray(response.data)
        || response.data.length !== input.texts.length || response.data.some(row => !isObject(row) || row.object !== 'embedding'
          || typeof row.index !== 'number' || !Number.isSafeInteger(row.index) || row.index < 0 || row.index >= input.texts.length)
        || new Set(response.data.map(row => (row as {index: number}).index)).size !== input.texts.length) throw new Error('Invalid embedding response rows')
      const vectors = [...response.data as {index: number; embedding: Json}[]].sort((a, b) => a.index - b.index).map(row => row.embedding)
      validateEmbeddingVectors(vectors, input.texts.length, this.descriptor.embedding)
      return {isError: false, content: {space: input.space, purpose: input.purpose, vectors, observation: {info, response},
        usage: response.usage ?? null}}
    } catch {
      return {isError: true, content: {error: {type: 'invalid_embedding_response', message: 'The original response does not satisfy the declared space or ordered vector contract. Do not insert these vectors. No inference was replayed.'},
        observation: {info, response}, usage: isObject(response) ? response.usage ?? null : null}}
    }
  }
}
