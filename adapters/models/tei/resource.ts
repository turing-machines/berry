import OpenAI from 'openai'
import {boundedResponse} from '../../http/bounded-response.ts'
import {Model} from '../model.ts'
import {Content} from '../../../runtime/memory/content.ts'
import {Embedding} from '../../../runtime/models/embedding.ts'
import {tokenUsage} from '../../../runtime/models/usage.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import type {ModelSupplier} from '../model.ts'
import type {Executor} from '../../../runtime/control/executor.ts'
import type {ModelAccess} from '../access.ts'
import type {Logger} from '../../../utils/log.ts'
import {isObject} from '../../../utils/object.ts'
import {readTEIConfiguration, teiEmbedding} from './configuration.ts'

// LocalModels activates this supplier using the selected credential revision.
export function teiSupplier(provider: string, configuration: unknown, send: typeof fetch = fetch): ModelSupplier {
  const selected = readTEIConfiguration(configuration)
  if (!selected.secret) throw new Error('Select a credential name for this authenticated model supplier')
  return {id: provider, key: selected.secret, async discover(access, signal, log) {
    return {models: [teiModel(provider, selected, access, signal, send, log)]}
  }}
}

// A configured server can be borrowed by several suppliers. Each model keeps
// its own credential and lifetime while sharing only the declared vector space.
export function teiModel(provider: string, configuration: unknown, access: ModelAccess | undefined, lifetime: AbortSignal,
  send: typeof fetch = fetch, log?: Logger): Model {
  const selected = readTEIConfiguration(configuration), model = selected.model
  if (!!selected.secret !== !!access) throw new Error('TEI credential does not match the selected configuration')
  const embedding = new Embedding(teiEmbedding(selected))
  const body = new Content({configuration: selected, access: access?.identity ?? null}, 32768)
  const infoURL = selected.url + '/info'
  const client = new OpenAI({apiKey: 'unused', adminAPIKey: null, organization: null, project: null,
    baseURL: selected.url + '/v1', maxRetries: 0, timeout: 35000, logLevel: 'off', fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.href !== infoURL && url.href !== selected.url + '/v1/embeddings') throw new Error('Unexpected TEI destination')
      const signal = AbortSignal.any([lifetime, ...(init?.signal ? [init.signal] : [])])
      const headers = new Headers(), supplied = new Headers(init?.headers)
      for (const name of ['accept', 'content-type']) {
        const value = supplied.get(name)
        if (value) headers.set(name, value)
      }
      if (access) headers.set('authorization', 'Bearer ' + await access.key(signal))
      signal.throwIfAborted()
      const response = await send(input, {...init, signal, headers, redirect: 'error'})
      const maximum = url.href === infoURL ? 65536 : embedding.spec.maxInputs * model.dimensions * 32 + 65536
      return boundedResponse(response, maximum, 'TEI response exceeds the selected allowance', log)
    }})
  const executor: Executor = {
    validate(snapshot) {if (snapshot.ref !== body.ref) throw new Error('TEI model selection changed')},
    async execute(ctx) {
      const signal = AbortSignal.any([ctx.signal, lifetime])
      signal.throwIfAborted()
      const {purpose, ...input} = ctx.input as {purpose: 'query' | 'document'; space: string; texts: readonly string[]}
      const {texts, space} = embedding.input(input)
      const trace = log?.with({callId: ctx.id, rootId: ctx.sessionId, executionId: ctx.threadId})
      let info
      try {info = await client.get<unknown>(infoURL, {signal})}
      catch {signal.throwIfAborted(); return {status: 'failed', value: {error: 'TEI server description is unavailable'}}}
      if (!isObject(info) || info.model_id !== model.id || info.model_sha !== model.revision || info.version !== model.runtime_version
        || info.sha !== model.runtime_revision || info.model_dtype !== model.dtype || !isObject(info.model_type)
        || !isObject(info.model_type.embedding) || info.model_type.embedding.pooling !== model.pooling || info.auto_truncate !== false
        || typeof info.served_model_name !== 'string' || !info.served_model_name || !Number.isSafeInteger(info.max_client_batch_size)
        || Number(info.max_client_batch_size) < texts.length) return {status: 'failed', value: {error: 'TEI configuration changed before inference'}}
      const prefix = purpose === 'query' ? model.query_prefix : model.document_prefix
      trace?.emit('trace', 'tei.embedding.dispatch', {count: texts.length})
      let response
      try {
        response = await client.embeddings.create({model: info.served_model_name, input: texts.map(text => prefix + text),
          dimensions: model.dimensions, encoding_format: 'float'}, {signal})
      } catch {
        signal.throwIfAborted()
        trace?.emit('warn', 'tei.embedding.unresolved', {outcome: 'unknown'})
        throw new Error('TEI inference outcome is unknown. The request was not replayed.')
      }
      try {
        if (response.object !== 'list' || response.model !== info.served_model_name || !Array.isArray(response.data)
          || response.data.length !== texts.length) throw new Error('Invalid TEI response')
        const rows = [...response.data].sort((a, b) => a.index - b.index)
        if (rows.some((row, i) => row.object !== 'embedding' || row.index !== i)) throw new Error('Invalid TEI response rows')
        const usage = tokenUsage(response.usage == null ? null : {inputTokens: response.usage.prompt_tokens, totalTokens: response.usage.total_tokens})
        const value = embedding.result({space, vectors: rows.map(row => row.embedding), usage}, texts.length)
        trace?.emit('trace', 'tei.embedding.completed', {count: texts.length})
        return {status: 'completed', value}
      } catch {return {status: 'failed', value: {error: 'TEI response does not satisfy the selected vector space'}}}
    },
  }
  const {input, ...contract} = embedding.contract.definition
  return new Model(provider, model.id, 'embedding', {id: provider + '/embedding', body: body.value, ...contract,
    input: {...input, required: ['space', 'texts', 'purpose'], properties: {...input!.properties as Record<string, Value>,
      purpose: {enum: ['query', 'document']}}}, executor}, {embedding})
}
