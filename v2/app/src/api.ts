export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }

export type MessagePart =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'json'; value: JsonValue }>
  | Readonly<{ kind: 'block'; block: string }>

export type Block = Readonly<{
  id: string
  type: string
  payload: JsonValue
  provenance: Readonly<{ kind: string; data: JsonValue }>
  parents: readonly string[]
}>

export type Head = Readonly<{
  name: string
  tip: string
  epoch: number
  status: 'open' | 'closed'
  inputQueue: readonly string[]
}>

export type LlmConfig = Readonly<{
  model: Readonly<{ provider: string; model: string }>
  params?: JsonValue
}>

export type SyncResult = Readonly<{ head: Head; blocks: readonly Block[]; config: LlmConfig }>
export type EventRecord = Readonly<{ sequence: number; head: string; event: JsonValue }>
export type EventResult = Readonly<{ cursor: number; events: readonly EventRecord[] }>

export class BerryApi {
  readonly base: string
  private readonly token: string | undefined

  constructor(base: string, token?: string) {
    this.base = base.replace(/\/$/, '')
    this.token = token === undefined || token.length === 0 ? undefined : token
  }

  async sync(head: string, cursor?: Head, wait = 25_000, signal?: AbortSignal): Promise<SyncResult> {
    const query = new URLSearchParams({ wait: String(wait) })
    if (cursor !== undefined) {
      query.set('after', cursor.tip)
      query.set('epoch', String(cursor.epoch))
      query.set('queue', String(cursor.inputQueue.length))
    }
    return await this.json(`/v1/heads/${encodeURIComponent(head)}/sync?${query}`, { signal }) as unknown as SyncResult
  }

  async events(head: string, after?: number, wait = 25_000, signal?: AbortSignal): Promise<EventResult> {
    const query = new URLSearchParams({ wait: String(wait) })
    if (after !== undefined) query.set('after', String(after))
    return await this.json(`/v1/heads/${encodeURIComponent(head)}/events?${query}`, { signal }) as unknown as EventResult
  }

  async block(id: string, signal?: AbortSignal): Promise<Block> {
    return object(await this.json(`/v1/blocks/${encodeURIComponent(id)}`, { signal })).block as unknown as Block
  }

  async message(head: string, parts: readonly MessagePart[], signal?: AbortSignal): Promise<string> {
    const value = object(await this.json(`/v1/heads/${encodeURIComponent(head)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parts }),
      signal,
    }))
    return String(value.block)
  }

  async blob(head: string, bytes: ArrayBuffer, mediaType: string, signal?: AbortSignal): Promise<string> {
    const value = object(await this.json(`/v1/heads/${encodeURIComponent(head)}/blobs`, {
      method: 'POST',
      headers: { 'content-type': mediaType },
      body: bytes,
      signal,
    }))
    return String(value.block)
  }

  async interrupt(head: string): Promise<void> {
    await this.json(`/v1/heads/${encodeURIComponent(head)}/interrupt`, { method: 'POST' })
  }

  blobSource(id: string): Readonly<{ uri: string; headers?: Readonly<Record<string, string>> }> {
    const uri = `${this.base}/v1/blobs/${encodeURIComponent(id)}`
    return this.token === undefined ? { uri } : { uri, headers: { authorization: `Bearer ${this.token}` } }
  }

  private async json(path: string, init: RequestInit = {}): Promise<JsonValue> {
    const headers = new Headers(init.headers)
    if (this.token !== undefined) headers.set('authorization', `Bearer ${this.token}`)
    const response = await fetch(`${this.base}${path}`, { ...init, headers })
    const value: unknown = await response.json()
    if (!response.ok) {
      const fault = isObject(value) && isObject(value.fault) && typeof value.fault.code === 'string'
        ? value.fault.code
        : `http_${response.status}`
      throw new Error(fault)
    }
    return value as JsonValue
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function object(value: JsonValue): Readonly<Record<string, JsonValue>> {
  if (!isObject(value)) throw new Error('invalid_server_response')
  return value as Readonly<Record<string, JsonValue>>
}
