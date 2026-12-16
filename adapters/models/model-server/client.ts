import {capture, type Value} from '../../../runtime/memory/value.ts'
import type {ModelAccess} from '../access.ts'
import {isObject} from '../../../utils/object.ts'
import {serviceURL} from '../../http/service-url.ts'
import {boundedResponse} from '../../http/bounded-response.ts'
import {ModelServerRefusal} from './refusal.ts'

export type ModelSelection = Readonly<{model: string; revision: string; operation: string}>

// The service owns its backends, queues and operation schemas. This connection
// owns the wire contract and credential use, with no model-family knowledge.
export class ModelServerClient {
  readonly url: string
  readonly #access: ModelAccess
  readonly #fetch: typeof fetch
  constructor(url: string, access: ModelAccess, request: typeof fetch = fetch) {
    this.url = serviceURL(url)
    this.#access = access
    this.#fetch = request
  }

  get identity() {return this.#access.identity}

  async #request(path: string, signal: AbortSignal, body?: string): Promise<Response> {
    let key: string
    try {key = await this.#access.key(signal)}
    catch {signal.throwIfAborted(); throw new ModelServerRefusal('Selected model-server access is unavailable')}
    signal.throwIfAborted()
    try {
      return await this.#fetch(this.url + path, {method: body === undefined ? 'GET' : 'POST',
        headers: {authorization: 'Bearer ' + key, ...(body === undefined ? {} : {'content-type': 'application/json'})},
        ...(body === undefined ? {} : {body}), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(35000)])})
    } catch {throw new Error(body === undefined ? 'Inference catalog was not observed; no computation was submitted'
      : 'Inference response was not observed; computation may have run. No request was replayed')}
  }

  async #json(response: Response): Promise<Value> {
    if (!response.body) throw new Error('Inference response has no body')
    try {
      const capacity = 131072
      const bytes = await boundedResponse(response, capacity, 'Inference response exceeded its allowance').arrayBuffer()
      return capture(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)), capacity)
    } catch {throw new Error('Inference response was incomplete or invalid; no request was replayed')}
  }

  async #catalog(signal: AbortSignal): Promise<readonly Value[]> {
    const response = await this.#request('/v1/models', signal)
    if (!response.ok) {await response.body?.cancel(); throw new ModelServerRefusal('Inference catalog is unavailable or credential was refused; no computation was submitted')}
    const value = await this.#json(response)
    if (!isObject(value) || !Array.isArray(value.models) || value.models.length > 32
      || value.models.some(item => !isObject(item) || typeof item.id !== 'string' || typeof item.ready !== 'boolean')
      || new Set(value.models.map(item => (item as {id: string}).id)).size !== value.models.length)
      throw new ModelServerRefusal('Invalid inference model catalog; no computation was submitted')
    return value.models
  }

  async infer(selection: ModelSelection, input: Value, signal: AbortSignal): Promise<Readonly<{output: Value; usage: Value}>> {
    if (!selection.model || !selection.revision || !selection.operation) throw new ModelServerRefusal('Select an exact model revision and supported operation')
    // Failure observing a read-only catalog precedes the inference dispatch.
    let catalog: readonly Value[]
    try {catalog = await this.#catalog(signal)}
    catch {signal.throwIfAborted(); throw new ModelServerRefusal('Selected inference catalog is unavailable')}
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
