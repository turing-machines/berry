import {address, immutable, type Json} from '../../machine/memory/value.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {isObject} from '../../utils/object.ts'

export class ModelServerRefusal extends Error {}
export type ModelServerConnection = Readonly<{url: string; secret: string}>
export type ModelSelection = Readonly<{model: string; revision: string; operation: string}>

// The service owns its backends, queues and operation schemas. This connection
// owns the wire contract and credential use, with no model-family knowledge.
export class ModelServerClient {
  readonly version: string
  readonly #connection: ModelServerConnection
  readonly #secrets: SecretResolver
  readonly #fetch: typeof fetch
  readonly #credential: string
  readonly #lifetime = new AbortController()
  constructor(connection: ModelServerConnection, secrets: SecretResolver, credential: string, request: typeof fetch = fetch) {
    const url = new URL(connection.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/' || !connection.secret)
      throw new Error('Inference connection requires an HTTP origin and credential reference')
    if (url.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) throw new Error('Remote inference requires HTTPS')
    this.#connection = Object.freeze({url: url.origin, secret: connection.secret})
    this.#secrets = secrets; this.#fetch = request; this.#credential = credential
    this.version = address({implementation: 'inference-client-v1', connection: this.#connection, custody: secrets.version, credential})
  }

  close(): void {this.#lifetime.abort(new Error('Model-server connection is closed'))}

  async authorize(): Promise<void> {await this.#credentialValue()}

  async #credentialValue(): Promise<string> {
    this.#lifetime.signal.throwIfAborted()
    const selected = await this.#secrets.use(this.#connection.secret, this.#connection.url)
    if (selected.version !== this.#credential) throw new ModelServerRefusal('Selected model-server credential changed; prepare a new resource. No request was dispatched')
    return selected.value
  }

  async #request(path: string, signal: AbortSignal, body?: string): Promise<Response> {
    signal = AbortSignal.any([signal, this.#lifetime.signal]); signal.throwIfAborted()
    const key = await this.#credentialValue()
    signal.throwIfAborted()
    try {
      return await this.#fetch(this.#connection.url + path, {method: body === undefined ? 'GET' : 'POST',
        headers: {authorization: 'Bearer ' + key, ...(body === undefined ? {} : {'content-type': 'application/json'})},
        ...(body === undefined ? {} : {body}), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(35000)])})
    } catch {throw new Error(body === undefined ? 'Inference catalog was not observed; no computation was submitted'
      : 'Inference response was not observed; computation may have run. No request was replayed')}
  }

  async #json(response: Response): Promise<Json> {
    const reader = response.body?.getReader()
    if (!reader) throw new Error('Inference response has no body')
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      for (;;) {
        const item = await reader.read()
        if (item.done) break
        bytes += item.value.length
        if (bytes > 131072) throw new Error('Inference response exceeded its allowance')
        chunks.push(item.value)
      }
      return immutable(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch {throw new Error('Inference response was incomplete or invalid; no request was replayed')}
    finally {await reader.cancel().catch(() => {})}
  }

  async catalog(signal: AbortSignal): Promise<readonly Json[]> {
    const response = await this.#request('/v1/models', signal)
    if (!response.ok) {await response.body?.cancel(); throw new ModelServerRefusal('Inference catalog is unavailable or credential was refused; no computation was submitted')}
    const value = await this.#json(response)
    if (!isObject(value) || !Array.isArray(value.models) || value.models.length > 32
      || value.models.some(item => !isObject(item) || typeof item.id !== 'string' || typeof item.ready !== 'boolean')
      || new Set(value.models.map(item => (item as {id: string}).id)).size !== value.models.length)
      throw new ModelServerRefusal('Invalid inference model catalog; no computation was submitted')
    return value.models
  }

  async infer(selection: ModelSelection, input: Json, signal: AbortSignal): Promise<Readonly<{output: Json; usage: Json}>> {
    if (!selection.model || !selection.revision || !selection.operation) throw new ModelServerRefusal('Select an exact model revision and supported operation')
    const catalog = await this.catalog(signal)
    const selected = catalog.find(item => isObject(item) && item.id === selection.model)
    if (!isObject(selected) || selected.ready !== true || selected.revision !== selection.revision || !Array.isArray(selected.operations)
      || !selected.operations.some(item => isObject(item) && item.name === selection.operation))
      throw new ModelServerRefusal('Selected model revision or operation is unavailable; no computation was submitted')
    const body = JSON.stringify({...selection, input})
    if (Buffer.byteLength(body) > 1048576) throw new ModelServerRefusal('Inference input exceeds the one MiB request allowance; no computation was submitted')
    const response = await this.#request('/v1/infer', signal, body)
    if (!response.ok) {
      await response.body?.cancel()
      if ([400, 401, 409, 413, 415, 429].includes(response.status)) throw new ModelServerRefusal('Inference request was refused before computation (HTTP ' + response.status + ')')
      throw new Error('Inference did not return a result (HTTP ' + response.status + '); computation may have run. No request was replayed')
    }
    const value = await this.#json(response)
    if (!isObject(value) || value.model !== selection.model || value.revision !== selection.revision || value.operation !== selection.operation
      || value.output === undefined || value.usage === undefined) throw new Error('Inference result does not match the accepted model and operation; no request was replayed')
    return {output: value.output, usage: value.usage}
  }
}
