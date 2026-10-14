import {PROTOCOL_VERSION, client, type AgentCapabilities, type ListSessionsRequest, type ListSessionsResponse} from '@agentclientprotocol/sdk'
import type {Json} from '../../machine/memory/value.ts'
import {immutable} from '../../machine/memory/value.ts'
import {isReference, reference, type Reference} from '../../machine/memory/memory.ts'
import type {ContentReader} from '../../machine/memory/retained.ts'
import type {ProcessHandle} from '../../machine/computer.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {ACPTransport} from './transport.ts'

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

// One explicit metadata read. The caller owns the process; no session, callbacks,
// scoped MCP endpoint or prompt is opened. Native cursors remain opaque and are
// wrapped with their exact source/runtime identity by the resource.
export async function listNativeSessions(process: ProcessHandle, signal: AbortSignal, source: string, scope: string,
  retain: (value: Json) => Promise<string>, query: Readonly<{cwd?: string; cursor?: string}>): Promise<NativeSessionPage> {
  const transport = new ACPTransport(process, signal, {frameBytes: 4 * 1048576, outputBytes: 65536, totalBytes: 8 * 1048576})
  const app = client({name: 'Berry session discovery'})
    .onNotification('session/update', () => {transport.notificationHandled()})
  const connection = app.connect(transport.stream)
  try {
    const initialized = await connection.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION, clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: {}})
    if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('Session discovery requires ACP v1')
    const capabilities = sessionCapabilities(initialized.agentCapabilities ?? {})
    if (!capabilities.list) return {capabilities, items: [], supported: false, complete: false} as const
    const page = await connection.agent.request<ListSessionsResponse, ListSessionsRequest>('session/list', query)
    if (page.sessions.length > 512 || page.nextCursor && page.nextCursor.length > 8192) throw new Error('Native session page exceeds the discovery allowance')
    const items = []
    for (const item of page.sessions) {
      signal.throwIfAborted()
      const native = nativeSession({source, scope, nativeId: item.sessionId, cwd: item.cwd})
      items.push({session: reference(await retain(native)), cwd: native.cwd,
        ...(item.title ? {title: item.title.slice(0, 1024)} : {}), ...(item.updatedAt ? {updatedAt: item.updatedAt} : {})})
    }
    return {capabilities, items, supported: true, complete: !page.nextCursor, ...(page.nextCursor ? {next: page.nextCursor} : {})}
  } finally {connection.close(); await transport.close()}
}
