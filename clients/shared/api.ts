import { createParser } from 'eventsource-parser'
import {connection as readConnection, type Connection} from './connection.ts'
export type {Connection} from './connection.ts'
import type { Machine } from '../../machine/machine.ts'
import type { Agents } from '../../machine/agents.ts'
import type { Json } from '../../machine/memory/value.ts'

export type Page = Awaited<ReturnType<Machine['read']>>
export type Execution = Awaited<ReturnType<Machine['inspect']>>
export type ExecutionStatus = ReturnType<Machine['status']>
export type HistoryPage = Awaited<ReturnType<Agents['history']>>
export type Observation = Awaited<ReturnType<Machine['observe']>>
export type Agent = Readonly<{ id: string; target: string; name: string; title?: string; description: string; conversation: boolean; acceptsEmptyInput?: boolean; available: boolean; reason?: string; executionId?: string; instanceId?: string | undefined; selection?: Machine['selections'][number] }>
export type AssemblyStatus = Readonly<{pending: readonly Readonly<{id: string; reason: string;
  agents: readonly Readonly<{id: string; name: string; title: string; description: string}>[]}>[]}>
export type PendingAgent = AssemblyStatus['pending'][number]['agents'][number] & Readonly<{pending: true; available: false; installation: string; reason: string}>
export type Instance = Awaited<ReturnType<Agents['describe']>>
export type Home = NonNullable<Agents['home']>
type MachineInfo = Readonly<{ machineId: string; generation: number; resettable: boolean; entry?: string; home?: Home; agents: readonly Agent[]; executionId?: string; resources?: readonly string[] }>
export type Preparation = Machine['installations'][number]
export type ConversationUpdate = ReturnType<Agents['reviewContinuation']>

const pause = (signal: AbortSignal, milliseconds: number) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
  signal.addEventListener('abort', abort, {once: true})
})

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export class TransportError extends Error {
  readonly code: string | undefined
  constructor(method: string, path: string, cause: unknown) {
    // Retain diagnostic identity without echoing URLs, credentials or arbitrary
    // transport bodies into a UI error. The original cause remains inspectable.
    const code = (cause as {cause?: {code?: unknown}} | null)?.cause?.code
    const safe = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined
    super(`Machine ${method} ${path.split('?')[0]} transport failed${safe ? ` (${safe})` : ''}`, {cause})
    this.name = 'TransportError'
    this.code = safe
  }
}

export class Api {
  readonly url: string
  readonly #token: string
  readonly #fetch: typeof fetch
  readonly #poll: boolean

  constructor(connection: Connection, request: typeof fetch, observation: 'stream' | 'poll' = 'stream') {
    const settings = readConnection(connection)
    this.url = settings.url
    this.#token = settings.token
    this.#fetch = request
    this.#poll = observation === 'poll'
  }

  async #request(path: string, signal: AbortSignal, body?: Json, bundle?: Uint8Array): Promise<Response> {
    const text = bundle === undefined ? body === undefined ? undefined : JSON.stringify(body) : new TextDecoder('utf-8', {fatal: true}).decode(bundle)
    if (bundle === undefined && text && new TextEncoder().encode(text).length > 8_388_608) throw new Error('Message exceeds the machine request limit')
    const method = text === undefined ? 'GET' : 'POST'
    let response: Response
    try { response = await this.#fetch(this.url + path, {
      method: text === undefined ? 'GET' : 'POST', signal, credentials: 'omit', redirect: 'error',
      headers: { authorization: `Bearer ${this.#token}`, ...(text === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(text === undefined ? {} : { body: text }),
    }) } catch (error) {
      signal.throwIfAborted()
      throw new TransportError(method, path, error)
    }
    if (!response.ok) {
      let message = `Machine request failed (${response.status})`
      try { const value = await response.json(); if (typeof value.error === 'string') message = value.error } catch { /* Keep the HTTP status when a host returns no JSON. */ }
      throw new ApiError(response.status, message)
    }
    return response
  }

  async #json(path: string, signal: AbortSignal, body?: Json): Promise<unknown> {
    // One read allowance spans attempts and body consumption. Writes retain
    // their explicit receipt/retry owners; this loop must never replay effects.
    const allowance = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    for (let attempt = 0; ; attempt++) {
      allowance.throwIfAborted()
      try {
        const response = await this.#request(path, allowance, body)
        let text: string
        try { text = await response.text() }
        catch (error) { allowance.throwIfAborted(); throw new TransportError(body === undefined ? 'GET' : 'POST', path, error) }
        return JSON.parse(text)
      } catch (error) {
        allowance.throwIfAborted()
        if (body !== undefined || attempt >= 2 || !(error instanceof TransportError
          || error instanceof ApiError && [502, 503, 504].includes(error.status))) throw error
        await pause(allowance, 200 * (attempt + 1))
      }
    }
  }

  async admit(bundle: Uint8Array, signal: AbortSignal): Promise<string> {
    const value = await (await this.#request('/bundles', AbortSignal.any([signal, AbortSignal.timeout(30_000)]), undefined, bundle)).json()
    if (typeof value.root !== 'string') throw new Error('Invalid content receipt')
    return value.root
  }
  async prepare(root: string, permissions: readonly string[], signal: AbortSignal): Promise<Preparation> {
    return await this.#json('/preparations', signal, {root, permissions}) as Preparation
  }
  async inspectBundle(root: string, signal: AbortSignal): Promise<Awaited<ReturnType<Machine['inspectBundle']>>> {
    return await this.#json(`/bundles/${encodeURIComponent(root)}/inspection`, signal) as Awaited<ReturnType<Machine['inspectBundle']>>
  }
  async preparations(signal: AbortSignal): Promise<readonly Preparation[]> {
    return (await this.#json('/preparations', signal) as {items: Preparation[]}).items
  }
  async targets(signal: AbortSignal): Promise<Machine['targets']> {
    return (await this.#json('/targets', signal) as {items: Machine['targets']}).items
  }
  async installations(signal: AbortSignal): Promise<Machine['selections']> {
    return (await this.#json('/installations', signal) as {selections: Machine['selections']}).selections
  }
  async invoke(root: string, entry: string, requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json('/executions', signal, {root, entry, requestId, ...(input === undefined ? {} : {input})}) as {executionId?: unknown}
    if (typeof value.executionId !== 'string') throw new Error('Invalid invocation receipt')
    return value.executionId
  }
  async value(address: string, signal: AbortSignal): Promise<Json> {
    return await this.#json(`/values/${encodeURIComponent(address)}`, signal) as Json
  }
  async unresolved(signal: AbortSignal): Promise<Machine['unresolvedCalls']> {
    return await this.#json('/calls', signal) as Machine['unresolvedCalls']
  }
  async reconcile(id: string, reason: string, signal: AbortSignal): Promise<void> {
    await this.#json(`/calls/${encodeURIComponent(id)}/reconcile`, signal, {reason})
  }
  async start(requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json('/executions', signal, {requestId, ...(input === undefined ? {} : {input})}) as {executionId: string}
    if (typeof value.executionId !== 'string') throw new Error('Invalid invocation receipt')
    return value.executionId
  }
  async *export(root: string | undefined, signal: AbortSignal, allowance?: {bytes: number; values: number}): AsyncGenerator<Uint8Array> {
    const query = allowance ? `?bytes=${allowance.bytes}&values=${allowance.values}` : ''
    const response = await this.#request(`/bundles${root === undefined ? '' : `/${encodeURIComponent(root)}`}${query}`, signal)
    if (!response.body) throw new Error('Bundle stream is unavailable')
    const reader = response.body.getReader()
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) return
        yield chunk.value
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  }

  async info(signal: AbortSignal): Promise<MachineInfo> {
    const value = await this.#json('/machine', signal) as MachineInfo
    if (typeof value.machineId !== 'string' || value.executionId !== undefined && typeof value.executionId !== 'string') throw new Error('Invalid machine identity')
    if (value.entry !== undefined && typeof value.entry !== 'string' || !Array.isArray(value.agents) || value.agents.some(agent => !agent
      || typeof agent.id !== 'string' || typeof agent.target !== 'string' || typeof agent.name !== 'string' || typeof agent.description !== 'string'
      || agent.title !== undefined && typeof agent.title !== 'string'
      || typeof agent.available !== 'boolean' || agent.reason !== undefined && typeof agent.reason !== 'string'
      || agent.instanceId !== undefined && typeof agent.instanceId !== 'string'
      || typeof agent.conversation !== 'boolean' || agent.executionId !== undefined && typeof agent.executionId !== 'string')
      || new Set(value.agents.map(agent => agent.id)).size !== value.agents.length) throw new Error('Invalid agent listing')
    if (value.resources !== undefined && (!Array.isArray(value.resources) || value.resources.some(name => typeof name !== 'string'))) throw new Error('Invalid machine resources')
    if (!Number.isSafeInteger(value.generation) || Number(value.generation) < 0 || typeof value.resettable !== 'boolean') throw new Error('Invalid machine lifecycle')
    return value
  }
  async openAgent(id: string, signal: AbortSignal): Promise<string> {
    const value = await this.#json(`/agents/${encodeURIComponent(id)}/open`, signal, {}) as { executionId?: unknown }
    if (typeof value.executionId !== 'string') throw new Error('Invalid conversation receipt')
    return value.executionId
  }
  async instances(signal: AbortSignal): Promise<readonly Instance[]> {
    const items: Instance[] = []
    let after = 0
    for (;;) {
      const page = await this.#json(`/instances?after=${after}&limit=128`, signal) as { items: Instance[]; cursor: number; more: boolean }
      if (!Array.isArray(page.items) || !Number.isSafeInteger(page.cursor) || page.cursor < after
        || typeof page.more !== 'boolean' || page.more && page.cursor <= after
        || page.items.some(item => !item || typeof item.id !== 'string' || typeof item.target !== 'string' || typeof item.name !== 'string'
          || item.agentId !== undefined && typeof item.agentId !== 'string'
          || typeof item.description !== 'string' || item.title !== undefined && typeof item.title !== 'string'
          || typeof item.executionId !== 'string' || typeof item.conversation !== 'boolean' || typeof item.available !== 'boolean'
          || typeof item.preview !== 'string' || typeof item.acceptsInput !== 'boolean'
          || !Number.isSafeInteger(item.startedAt) || !Number.isSafeInteger(item.updatedAt) || !Number.isSafeInteger(item.revision)
          || !['running', 'idle', 'terminated', 'unknown'].includes(item.status))) throw new Error('Invalid instance listing')
      items.push(...page.items)
      if (!page.more) return items
      after = page.cursor
    }
  }
  async startAgent(id: string, requestId: string, signal: AbortSignal, input?: Json): Promise<string> {
    const value = await this.#json(`/agents/${encodeURIComponent(id)}/start`, signal, { requestId, ...(input === undefined ? {} : {input}) }) as { instanceId?: unknown }
    if (typeof value.instanceId !== 'string') throw new Error('Invalid instance receipt')
    return value.instanceId
  }
  async selectInstallation(id: string, version: number, root: string | null, signal: AbortSignal): Promise<Machine['selections'][number]> {
    const review = await this.reviewInstallation(id, version, root, signal)
    return await this.applyInstallation(id, version, root, review.review, signal)
  }
  async reviewInstallation(id: string, version: number, root: string | null, signal: AbortSignal): Promise<Awaited<ReturnType<Machine['reviewInstallation']>>> {
    return await this.#json(`/installations/${encodeURIComponent(id)}`, signal, {version, root, dryRun: true}) as Awaited<ReturnType<Machine['reviewInstallation']>>
  }
  async applyInstallation(id: string, version: number, root: string | null, review: string, signal: AbortSignal): Promise<Machine['selections'][number]> {
    return await this.#json(`/installations/${encodeURIComponent(id)}`, signal, {version, root, review}) as Machine['selections'][number]
  }
  async reset(generation: number, signal: AbortSignal): Promise<void> {
    await this.#json('/reset', signal, { generation })
  }
  async resource(name: string, signal: AbortSignal, command?: Json): Promise<unknown> {
    return this.#json(`/resources/${encodeURIComponent(name)}`, signal, command)
  }
  async *observe(name: string, signal: AbortSignal, transient = false): AsyncGenerator<unknown> {
    if (this.#poll && !transient) {
      for (;;) {
        yield await this.resource(name, signal)
        await pause(signal, 1000)
      }
    }
    const response = await this.#request(`/resources/${encodeURIComponent(name)}/events`, signal)
    if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) throw new Error('Resource stream is unavailable')
    const reader = response.body.getReader(), decoder = new TextDecoder()
    const values: unknown[] = []
    const parser = createParser({ maxBufferSize: 2_097_152, onError: error => { throw error }, onEvent: event => { values.push(JSON.parse(event.data)) } })
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) return
        parser.feed(decoder.decode(chunk.value, { stream: true }))
        while (values.length) yield values.shift()
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  }
  async resume(id: string, signal: AbortSignal): Promise<string> {
    const value = await this.#json(`/executions/${encodeURIComponent(id)}/resume`, signal, {}) as { executionId?: unknown }
    if (typeof value.executionId !== 'string') throw new Error('Invalid continuation receipt')
    return value.executionId
  }
  async reviewConversationUpdate(instanceId: string, executionId: string, preparation: string, signal: AbortSignal): Promise<ConversationUpdate> {
    return await this.#json(`/instances/${encodeURIComponent(instanceId)}/update`, signal,
      {executionId, preparation, dryRun: true}) as ConversationUpdate
  }
  async applyConversationUpdate(proposal: ConversationUpdate, signal: AbortSignal): Promise<string> {
    const value = await this.#json(`/instances/${encodeURIComponent(proposal.instanceId)}/update`, signal,
      {executionId: proposal.executionId, preparation: proposal.preparation, review: proposal.review}) as {executionId: string}
    return value.executionId
  }
  async read(id: string, after: number, signal: AbortSignal): Promise<Page> {
    return await this.#json(`/ports/${encodeURIComponent(id)}?after=${after}&limit=128`, signal) as Page
  }
  async inspect(id: string, signal: AbortSignal): Promise<Execution> {
    return await this.#json(`/executions/${encodeURIComponent(id)}`, signal) as Execution
  }
  async status(id: string, signal: AbortSignal): Promise<ExecutionStatus> {
    return await this.#json(`/executions/${encodeURIComponent(id)}/status`, signal) as ExecutionStatus
  }
  async history(id: string, signal: AbortSignal, options: {before?: number; after?: number; around?: number; pending?: string} = {}): Promise<HistoryPage> {
    const query = new URLSearchParams(Object.entries(options).map(([key, value]) => [key, String(value)]))
    const page = await this.#json(`/instances/${encodeURIComponent(id)}/history?${query}`, signal) as HistoryPage
    if (!Array.isArray(page.records) || page.records.length > 128 || ![page.start, page.end, page.cursor, page.total].every(Number.isSafeInteger)
      || page.start < 0 || page.start > page.cursor || page.cursor > page.end || page.end > page.total
      || page.more !== (page.cursor < page.end) || page.more && page.cursor <= page.start
      || page.records.length !== page.cursor - page.start
      || page.records.some((record, index) => record.position !== page.start + index || !Number.isSafeInteger(record.at)
        || typeof record.executionId !== 'string' || !Number.isSafeInteger(record.sequence) || record.sequence < 1
        || !['input', 'output'].includes(record.direction) || !['message', 'progress'].includes(record.kind))) throw new Error('Invalid conversation history page')
    return page
  }
  async calls(id: string, signal: AbortSignal): Promise<Observation> {
    const calls: Observation['calls'][number][] = []
    let after = 0
    for (;;) {
      const page = await this.#json(`/executions/${encodeURIComponent(id)}/calls?after=${after}&limit=128`, signal) as Observation
      if (page.executionId !== id || !Array.isArray(page.calls) || !Number.isSafeInteger(page.cursor)
        || page.cursor < after || typeof page.more !== 'boolean' || page.more && page.cursor <= after) throw new Error('Invalid call listing')
      calls.push(...page.calls)
      if (!page.more) return {...page, calls}
      after = page.cursor
    }
  }
  async cancel(id: string, signal: AbortSignal): Promise<Execution> {
    return await this.#json(`/executions/${encodeURIComponent(id)}/cancel`, signal, {}) as Execution
  }
  async send(id: string, message: { id: string; content: Json }, signal: AbortSignal): Promise<void> {
    const value = await this.#json(`/ports/${encodeURIComponent(id)}/messages`, signal, { messages: [message] }) as { sequences?: unknown }
    if (!Array.isArray(value.sequences) || value.sequences.length !== 1 || !Number.isSafeInteger(value.sequences[0])) throw new Error('Invalid message receipt')
  }

  async *subscribe(id: string, after: number, signal: AbortSignal): AsyncGenerator<Page> {
    if (this.#poll) {
      let cursor = after
      for (;;) {
        const page = await this.read(id, cursor, signal)
        if (page.cursor < cursor || page.more && page.cursor === cursor) throw new Error('Conversation history did not advance')
        cursor = page.cursor
        yield page
        if (page.outcome) return
        if (!page.more) await pause(signal, 350)
      }
    }
    const response = await this.#request(`/ports/${encodeURIComponent(id)}/events?after=${after}&limit=64`, signal)
    if (!response.headers.get('content-type')?.startsWith('text/event-stream') || !response.body) throw new Error('Machine did not open an event stream')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const pages: Page[] = []
    let cursor = after
    let buffered = 0
    const parser = createParser({
      maxBufferSize: 20_971_520,
      onError: error => { throw error },
      onEvent: event => {
        const page = JSON.parse(event.data) as Page
        if (!Array.isArray(page.records) || page.records.length > 128 || !Number.isSafeInteger(page.cursor)
          || page.cursor < cursor || typeof page.more !== 'boolean' || !Object.hasOwn(page, 'outcome')
          || event.id !== String(page.cursor)) throw new Error('Invalid stream page')
        for (const record of page.records) {
          if (record.sequence !== ++cursor || typeof record.id !== 'string' || !['input', 'output'].includes(record.direction)
            || !['message', 'progress'].includes(record.kind) || !Object.hasOwn(record, 'content')) throw new Error('Invalid stream record')
        }
        if (page.cursor !== cursor) throw new Error('Stream cursor skipped records')
        pages.push(page)
        buffered = 0
      },
    })
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) return
        buffered += chunk.value.byteLength
        if (buffered > 20_971_520) throw new Error('Stream page exceeds client limit')
        parser.feed(decoder.decode(chunk.value, { stream: true }))
        while (pages.length) yield pages.shift()!
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}
