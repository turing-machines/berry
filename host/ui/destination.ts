import type {RuntimeRef} from './runtime-ref.ts'
import {readWorkspaceReference} from './workspace-reference.ts'

/** A portable address, never credentials or permission to create new work.
 * It names what opens in a view: a thread, an agent or technical work in a
 * window; a page of the client itself, such as its settings; a workspace file,
 * a service such as a terminal or an app, a package's resource such as the
 * browser, or a session's declared interface in a tab beside a conversation.
 * It also names a message of a thread and a file of a workspace as the
 * sources of what a person quotes or attaches. */
export type Destination = Readonly<RuntimeRef & (ConversationReference | {kind: 'agent'; id: string} | {kind: 'execution'; id: string} | {kind: 'page'; id: string}
  | {kind: 'message'; thread: string; id: string} | {kind: 'file'; resource: string; id: string; session?: string; line?: number; endLine?: number}
  | {kind: 'resource'; id: string} | {kind: 'browser'; resource: string; id: string}
  | {kind: 'interface'; session: string; id: string})>

export type ConversationReference = Readonly<{kind: 'session'; id: string} | {kind: 'thread'; id: string}>
// Session membership comes from the runtime's thread projection. Its primary
// thread presents the session; another thread presents work within that session.
export function conversationReference(thread: Readonly<{id: string; sessionId: string}>): ConversationReference {
  return {kind: thread.id === thread.sessionId ? 'session' : 'thread', id: thread.id}
}

const kinds = ['session', 'thread', 'agent', 'execution', 'page', 'message', 'file', 'resource', 'browser', 'interface'] as const
// The field naming what holds the addressed item, for the kinds held by another.
const holders = {message: 'thread', file: 'resource', browser: 'resource', interface: 'session'} as const
export const destinationHolder = (kind: string) => Object.hasOwn(holders, kind) ? holders[kind as keyof typeof holders] : undefined
const identity = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(value)
export function destination(value: unknown): Destination {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid destination')
  const item = value as Record<string, unknown>, kind = String(item.kind), holder = destinationHolder(kind)
  const workspace = kind === 'file' ? readWorkspaceReference({resource: item.resource, path: item.id,
    ...(item.session === undefined ? {} : {session: item.session})}) : undefined
  if (!kinds.includes(kind as typeof kinds[number])
    || Object.keys(item).sort().join(',') !== ['generation', 'id', 'kind', 'runtimeId', ...holder ? [holder] : [],
      ...kind === 'file' ? ['session', 'line', 'endLine'].filter(key => item[key] !== undefined) : []].sort().join(',')
    || typeof item.runtimeId !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(item.runtimeId)
    || !Number.isSafeInteger(item.generation) || Number(item.generation) < 0
    || !(kind === 'file' ? workspace : identity(item.id)) || kind !== 'file' && holder && !identity(item[holder])
    || item.line !== undefined && (!Number.isSafeInteger(item.line) || Number(item.line) < 1)
    || item.endLine !== undefined && (item.line === undefined || !Number.isSafeInteger(item.endLine) || Number(item.endLine) < Number(item.line))) throw new Error('Invalid destination')
  return Object.freeze({kind, id: item.id, runtimeId: item.runtimeId, generation: item.generation, ...holder ? {[holder]: item[holder]} : {},
    ...kind === 'file' && item.session !== undefined ? {session: item.session} : {},
    ...item.line === undefined ? {} : {line: item.line}, ...item.endLine === undefined ? {} : {endLine: item.endLine}}) as Destination
}

export function destinationURL(value: Destination, origin?: string): string {
  const item = destination(value), holder = destinationHolder(item.kind)
  const url = origin === undefined ? new URL(`berry://open/${item.kind}`) : new URL(`/open/${item.kind}`, origin)
  if (origin !== undefined && !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid client origin')
  url.search = new URLSearchParams({runtime: item.runtimeId, generation: String(item.generation),
    ...holder ? {[holder]: String((item as Readonly<Record<string, unknown>>)[holder])} : {},
    ...item.kind === 'file' && item.session !== undefined ? {session: item.session} : {}, id: item.id}).toString()
  if (item.kind === 'file' && item.line !== undefined) url.hash = `L${item.line}${item.endLine === undefined ? '' : '-L' + item.endLine}`
  return url.href
}

export function parseDestination(raw: string, origin?: string): Destination {
  if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Invalid destination link')
  const url = new URL(raw)
  if (url.username || url.password || url.port && url.protocol === 'berry:') throw new Error('Invalid destination link')
  const native = url.protocol === 'berry:' && url.hostname === 'open'
  if (!native && (!origin || url.origin !== new URL(origin).origin || !['http:', 'https:'].includes(url.protocol))) {
    throw new Error('Untrusted destination link')
  }
  const match = (native ? /^\/([a-z]+)$/ : /^\/open\/([a-z]+)$/).exec(url.pathname)
  const holder = match ? destinationHolder(match[1]!) : undefined
  const lines = /^#L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(url.hash)
  if (url.hash && (match?.[1] !== 'file' || !lines)) throw new Error('Invalid destination link')
  const session = match?.[1] === 'file' && url.searchParams.has('session') ? url.searchParams.get('session')! : undefined
  if (!match || [...url.searchParams.keys()].sort().join(',') !== ['generation', 'id', 'runtime', ...holder ? [holder] : [], ...session === undefined ? [] : ['session']].sort().join(',')
    || !/^(0|[1-9]\d{0,15})$/.test(url.searchParams.get('generation') ?? '')) throw new Error('Invalid destination link')
  return destination({kind: match[1], id: url.searchParams.get('id'), runtimeId: url.searchParams.get('runtime'), generation: Number(url.searchParams.get('generation')),
    ...session === undefined ? {} : {session},
    ...holder ? {[holder]: url.searchParams.get(holder)} : {}, ...lines ? {line: Number(lines[1]), ...lines[2] ? {endLine: Number(lines[2])} : {}} : {}})
}
