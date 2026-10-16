import {PROTOCOL_VERSION, client, type AgentCapabilities, type ListSessionsRequest, type ListSessionsResponse} from '@agentclientprotocol/sdk'
import type {Json} from '../../machine/memory/value.ts'
import {immutable} from '../../machine/memory/value.ts'
import {isReference, reference, type Reference} from '../../machine/memory/memory.ts'
import type {ContentReader} from '../../machine/memory/retained.ts'
import type {ProcessHandle} from '../../machine/computer.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {ACPTransport} from './transport.ts'
import {TranscriptWriter, appendTranscript} from './transcript.ts'

export type NativeSessionReference = Readonly<{source: string; scope: string; nativeId: string; cwd: string}>
export type NativeSessionPage = Readonly<{capabilities: ReturnType<typeof sessionCapabilities>; supported: boolean; complete: boolean; next?: string;
  items: readonly Readonly<{session: Reference; cwd: string; title?: string; updatedAt?: string}>[]}>
export const nativeReferenceSchema = {type: 'object' as const, properties: {$ref: {type: 'string' as const}}, required: ['$ref'], additionalProperties: false}
export function nativeSession(value: unknown): NativeSessionReference {
  if (!isObject(value) || !hasKeys(value, ['source', 'scope', 'nativeId', 'cwd'])
    || typeof value.source !== 'string' || !value.source || value.source.length > 256
    || typeof value.scope !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.scope)
    || typeof value.nativeId !== 'string' || !value.nativeId || value.nativeId.length > 4096 || value.nativeId.includes('\0')
    || typeof value.cwd !== 'string' || !value.cwd || value.cwd.length > 8192 || value.cwd.includes('\0')) throw new Error('Invalid native session reference')
  return immutable(value) as NativeSessionReference
}
export async function readNativeSession(value: Reference, memory: ContentReader | undefined, source: string, scope: string) {
  if (!memory || !isReference(value)) throw new Error('A captured native session reference is required')
  const selected = nativeSession(await memory.get(value.$ref))
  if (selected.source !== source || selected.scope !== scope) throw new Error('Native session belongs to another source or profile')
  return selected
}
export function sessionCapabilities(capabilities: AgentCapabilities) {
  return {list: !!capabilities.sessionCapabilities?.list, load: capabilities.loadSession === true, resume: !!capabilities.sessionCapabilities?.resume}
}

// Read native replay through ACP without attaching a Berry conversation, tools,
// filesystem callbacks or a prompt. The original session owner is unchanged.
export async function readNativeHistory(process: ProcessHandle, signal: AbortSignal, native: NativeSessionReference,
  selected: Reference, capture: string, retain: (value: Json) => Promise<string>) {
  const transport = new ACPTransport(process, signal, {frameBytes: 4 * 1048576, outputBytes: 65536, totalBytes: 64 * 1048576, frames: 100000})
  const writer = new TranscriptWriter(retain, selected, capture, native.cwd)
  let failure: unknown, loading = false, replay = Promise.resolve()
  const app = client({name: 'Berry history reader'})
    .onRequest('session/request_permission', () => ({outcome: {outcome: 'cancelled'}}))
    .onNotification('session/update', ({params}) => {
      replay = replay.then(async () => {
        try {
          if (!loading || params.sessionId !== native.nativeId) throw new Error('History replay belongs to another session')
          if (!failure) await appendTranscript(writer, params.update)
        } catch (error) {failure ??= error}
        finally {transport.notificationHandled()}
      })
      return replay
    })
  const connection = app.connect(transport.stream)
  try {
    const initialized = await connection.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION,
      clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: {}})
    if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('History reading requires ACP v1')
    if (!initialized.agentCapabilities?.loadSession) return {transcript: await writer.finish('unavailable', 'This harness does not support ACP history replay.'), coverage: 'unavailable' as const}
    loading = true
    await connection.agent.request('session/load', {sessionId: native.nativeId, cwd: native.cwd, mcpServers: []})
    await replay
    if (failure) throw failure
    signal.throwIfAborted()
    return {transcript: await writer.finish('complete'), coverage: 'complete' as const}
  } catch {
    // Retain only observed messages; a partial replay is never an empty archive.
    await replay
    return {transcript: await writer.finish('partial', 'Native history replay did not complete.'), coverage: 'partial' as const}
  } finally {connection.close(); await transport.close()}
}

// Automatic ingestion captures one bounded inventory while native cursors stay
// on their original connection. Its owner pages the retained snapshot afterward;
// a durable background checkpoint never replays a connection-local cursor.
export async function listNativeSessions(process: ProcessHandle, signal: AbortSignal, source: string, scope: string,
  retain: (value: Json) => Promise<string>): Promise<NativeSessionPage> {
  const scan = new NativeSessionScan(process, signal), items: NativeSessionPage['items'][number][] = [], cursors = new Set<string>()
  let cursor: string | undefined
  try {
    for (;;) {
      const page = await scan.list(signal, source, scope, retain, cursor === undefined ? {} : {cursor})
      items.push(...page.items)
      if (items.length > 4096) throw new Error('Automatic native inventory exceeds its source allowance')
      if (!page.next) return {...page, items}
      if (cursors.has(page.next)) throw new Error('Native inventory cursor did not advance')
      cursors.add(page.next); cursor = page.next
    }
  } finally {await scan.close()}
}

// A cursor is owned by this exact discovery connection. Computer owns its
// process. No native session, callbacks, MCP endpoint or prompt is opened.
export class NativeSessionScan {
  readonly #transport: ACPTransport
  readonly #connection
  readonly #initialized
  #closing: Promise<void> | undefined
  constructor(process: ProcessHandle, signal: AbortSignal) {
    const transport = this.#transport = new ACPTransport(process, signal, {frameBytes: 4 * 1048576, outputBytes: 65536, totalBytes: 8 * 1048576})
    this.#connection = client({name: 'Berry session discovery'})
      .onNotification('session/update', () => {transport.notificationHandled()}).connect(transport.stream)
    this.#initialized = this.#connection.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION, clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: {}})
    void this.#initialized.catch(() => {})
  }
  get available(): boolean {return !this.#closing && !this.#connection.signal.aborted}
  async list(signal: AbortSignal, source: string, scope: string, retain: (value: Json) => Promise<string>,
    query: Readonly<{cwd?: string; cursor?: string}>): Promise<NativeSessionPage> {
    const abort = () => {void this.close().catch(() => {})}
    signal.throwIfAborted(); signal.addEventListener('abort', abort, {once: true})
    try {
      const initialized = await this.#initialized
      if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('Session discovery requires ACP v1')
      const capabilities = sessionCapabilities(initialized.agentCapabilities ?? {})
      if (!capabilities.list) return {capabilities, items: [], supported: false, complete: false} as const
      const page = await this.#connection.agent.request<ListSessionsResponse, ListSessionsRequest>('session/list', query)
      if (page.sessions.length > 512 || page.nextCursor && page.nextCursor.length > 8192) throw new Error('Native session page exceeds the discovery allowance')
      const items = []
      for (const item of page.sessions) {
        signal.throwIfAborted()
        const native = nativeSession({source, scope, nativeId: item.sessionId, cwd: item.cwd})
        items.push({session: reference(await retain(native)), cwd: native.cwd,
          ...(item.title ? {title: item.title.slice(0, 1024)} : {}), ...(item.updatedAt ? {updatedAt: item.updatedAt} : {})})
      }
      return {capabilities, items, supported: true, complete: !page.nextCursor, ...(page.nextCursor ? {next: page.nextCursor} : {})}
    } finally {signal.removeEventListener('abort', abort)}
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {this.#connection.close(); await this.#transport.close()})()
  }
}
