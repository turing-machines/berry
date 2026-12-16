import {sessionModelUpdate, sessionInput, startSessionCommand, type ForkSession} from '../runtime/control/access.ts'
import type {Client, RuntimeOperation} from '../runtime/control/client.ts'
import type {SessionQuery} from '../runtime/control/session-page.ts'
import {historyPositionSchema, type HistoryPageOptions} from '../runtime/control/history-page.ts'
import type {ContentQuery} from '../runtime/control/history-entry.ts'
import type {SearchQuery} from '../runtime/control/history-search.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {isSurfaceId} from '../utils/surface.ts'
import {admission, receipt, type PortObservation} from './protocol.ts'
import {admittedOutput} from './session-stream.ts'
import {SessionError} from './session-error.ts'
import {address, name} from '../runtime/history/name.ts'
import type {ObservationId} from './routes.ts'

export type SessionReader = Pick<Client, 'listSessions' | 'readSession' | 'history' | 'streamSessionEvents'>
type Call = Readonly<{data: unknown; signal: AbortSignal; output?: AbortSignal; publishedHistoryOnly?: true | undefined
  lendPorts?(start: () => ReturnType<Client['startSession']>): ReturnType<Client['startSession']>
  files?: Parameters<Client['startSession']>[0]['files']; resolveEntry?: ((name: string) => string) | undefined
  views?: {open(session: string, surface: string | undefined, signal: AbortSignal): Promise<string>} | undefined}>

// Interrupt and audio attachment must both name the original Call.
export function originalCall(data: unknown): string {
  const message = 'Expected one original call address'
  if (!isObject(data) || !hasKeys(data, ['call']) || typeof data.call !== 'string') throw new SessionError('invalid', message)
  return SessionError.parse(address, data.call, message)
}

function target(data: unknown) {
  if (!isObject(data) || typeof data.sessionId !== 'string' || !data.sessionId) throw new SessionError('invalid', 'Expected a session identity')
  const {sessionId: session, ...args} = data
  return {session: SessionError.parse(name, session, 'Invalid session ID'), args}
}

function observedPorts(value: unknown): {ports?: 'both'} {
  if (value === undefined) return {}
  if (value !== 'both') throw new SessionError('invalid', 'Expected ports=both')
  return {ports: value}
}

export function portObservation(args: Record<string, unknown>): PortObservation {
  const {after, tail, includeInput} = args
  if (!hasKeys(args, [], ['after', 'tail', 'includeInput']) || includeInput !== undefined && typeof includeInput !== 'boolean'
    || after !== undefined && (typeof after !== 'string' || !after || after.length > historyPositionSchema.maxLength)
    || tail !== undefined && typeof tail !== 'number') throw new SessionError('invalid', 'Invalid output position')
  return {...(after !== undefined && {after}), ...(tail !== undefined && {tail}), ...(includeInput !== undefined && {includeInput})}
}

function sessionOnly(data: unknown) {
  const {session, args} = target(data)
  if (!hasKeys(args, [])) throw new SessionError('invalid', 'This operation does not accept arguments')
  return session
}

// Retained placements implement the same observations as a live grant.
export const observations = {
  async readSession(client, {data, signal}) {return client.readSession(sessionOnly(data), signal)},
  async listSessions(client, {data, signal}) {return SessionError.query(client.listSessions(data as SessionQuery, signal), 'Invalid session page request')},
  async 'history.searchEntries'(client, {data, signal}) {return client.history.searchEntries(data as SearchQuery, signal)},
  async 'history.readEntries'(client, {data, signal}) {
    const {session, args} = target(data)
    return SessionError.query(client.history.readEntries(session, args as HistoryPageOptions, signal), 'Invalid history page request')
  },
  async 'history.readFile'(client, {data, signal, publishedHistoryOnly}) {
    return SessionError.query(client.history.readFile(data as ContentQuery, signal, publishedHistoryOnly), 'Invalid history file request')
  },
  async 'history.readValue'(client, {data, signal, publishedHistoryOnly}) {return SessionError.query(client.history.readValue(data as ContentQuery, signal, publishedHistoryOnly), 'Invalid content request')},
  async streamSessionEvents(client, {data, signal, output = signal}) {
    const {session, args} = target(data)
    return client.streamSessionEvents(session, portObservation(args), output)
  },
} satisfies Record<ObservationId, (client: SessionReader, call: Call) => Promise<unknown>>

export const sessionMethods = {
  ...observations,
  async readRuntime(client, {data, signal}) {
    if (!hasKeys(data, [])) throw new SessionError('invalid', 'This operation does not accept arguments')
    signal.throwIfAborted()
    return client.runtime
  },
  async startSession(client, {data, signal, files, resolveEntry, output, lendPorts}) {
    if (!isObject(data)) throw new SessionError('invalid', 'Expected a start request')
    const {ports, ...command} = data
    if (ports !== undefined && !lendPorts && !output) throw new SessionError('invalid', 'Port observation requires a stream')
    const observation = observedPorts(ports)
    const args = SessionError.parse(startSessionCommand, command, 'Invalid start request')
    const start = () => client.startSession({...args, binding: resolveEntry ? resolveEntry(args.binding) : args.binding, files}, signal, {attach: true})
    const started = observation.ports && !output && lendPorts ? await lendPorts(start) : await start()
    const accepted = admission(started)
    return output ? admittedOutput(accepted, () => client.streamSessionEvents(accepted.sessionId, {includeInput: !!observation.ports}, output, started.attachment)) : accepted
  },
  async forkSession(client, {data, signal, resolveEntry}) {
    const {session, args} = target(data)
    if (resolveEntry && typeof args.binding === 'string') args.binding = resolveEntry(args.binding)
    return admission(await client.forkSession(session, args as ForkSession, signal))
  },
  async writeSessionInput(client, {data, files, signal}) {
    const {session, args} = target(data), input = SessionError.parse(sessionInput, args, 'Invalid input request')
    return receipt(await client.writeSessionInput(session, {...input, files}, signal))
  },
  async stopCurrentChildCall(client, {data}) {
    const {session, args} = target(data)
    if (!hasKeys(args, [], ['callId'])) throw new SessionError('invalid', 'Expected the original child callId')
    await client.stopCurrentChildCall(session, args.callId === undefined ? undefined : originalCall({call: args.callId}))
    return null
  },
  async listSessionModels(client, {data, signal}) {
    return client.listSessionModels(sessionOnly(data), signal)
  },
  async configureSession(client, {data, signal}) {
    const {session, args} = target(data)
    return client.configureSession(session, SessionError.parse(sessionModelUpdate, args, 'Invalid model settings'), signal)
  },
  async renameSession(client, {data, signal}) {
    const {session, args} = target(data)
    if (!hasKeys(args, ['title']) || typeof args.title !== 'string') throw new SessionError('invalid', 'Supply a session title')
    await client.renameSession(session, args.title, signal)
    return null
  },
  async deleteSession(client, {data}) {await client.deleteSession(sessionOnly(data)); return null},
  async stopSession(client, {data}) {await client.stopSession(sessionOnly(data)); return null},
  async closeSessionInput(client, {data}) {await client.closeSessionInput(sessionOnly(data)); return null},
  async openSessionView(client, {data, signal, views}) {
    if (!views) throw new SessionError('absent', 'Browser views are unavailable on this host', 'SESSION_VIEW_UNAVAILABLE')
    const {session, args} = target(data)
    let surface: string | undefined
    if (Object.keys(args).length) {
      if (!hasKeys(args, ['surface']) || !isSurfaceId(args.surface)) throw new SessionError('invalid', 'Invalid publication surface')
      surface = args.surface
    }
    await client.readSession(session, signal)
    return {url: await views.open(session, surface, signal)}
  },
} satisfies Record<RuntimeOperation | 'openSessionView' | 'readRuntime', (client: Client, call: Call) => Promise<unknown>>

export function isSessionMethod(name: string): name is keyof typeof sessionMethods {return Object.hasOwn(sessionMethods, name)}
