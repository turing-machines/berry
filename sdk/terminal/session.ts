import {randomUUID} from 'node:crypto'
import {primaryCallId} from '../../runtime/control/call/id.ts'
import type {PortObservation} from '../../runtime/control/session/output.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {SessionConfiguration, SessionConfigureRequest, SessionEvent, SessionModelsView} from '../../server/protocol.ts'
import {managementClient, directManagement, type Management} from '../client/management.ts'
import {Berry} from '../client/api.ts'

export type TerminalSession = Management & Readonly<{
  id: string
  shortId: string
  primaryCall: string
  api: Berry
  signal: AbortSignal
  send(value: Value, timeoutMs?: number): Promise<Receipt>
  stream(options?: PortObservation): AsyncIterable<SessionEvent>
  interrupt(callId?: string, timeoutMs?: number): Promise<void>
  listModels(timeoutMs?: number): Promise<SessionModelsView>
  configure(update: SessionConfigureRequest, timeoutMs?: number): Promise<SessionConfiguration>
  dispose(): void
}>

// Host-launched terminal presentations receive scoped runtime coordinates in
// their environment, mirroring browserSession() for web presentations.
export function terminalSession(env: Readonly<Record<string, string | undefined>> = process.env): TerminalSession {
  const url = env.BERRY_SESSION_API_URL || env.BERRY_RUNTIME_URL
  const token = env.BERRY_SERVER_TOKEN
  const id = env.BERRY_SESSION_ID
  if (!url || !token || !id) throw new Error('Terminal session coordinates are unavailable in this environment')
  const api = new Berry({url, token})
  const lifetime = new AbortController()
  const primaryCall = primaryCallId(id)
  const shortId = id.replace(/^sha256:/, '').slice(0, 12)
  let sending: Promise<unknown> = Promise.resolve()
  return Object.freeze({
    ...managementClient(directManagement(url, token, lifetime.signal)),
    id,
    shortId,
    primaryCall,
    api,
    signal: lifetime.signal,
    send(value: Value, timeoutMs = 60000): Promise<Receipt> {
      const requestId = randomUUID()
      const delivery = sending.catch(() => {}).then(() => api.writeSessionInput(id, {value, requestId},
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)])).catch(error => {
        throw new Error('Input could not be confirmed (request ' + requestId + '): '
          + (error instanceof Error ? error.message : String(error)), {cause: error})
      }))
      sending = delivery
      return delivery
    },
    stream(options: PortObservation = {includeInput: true}): AsyncIterable<SessionEvent> {
      return api.streamSessionEvents(id, options, lifetime.signal)
    },
    interrupt(callId?: string, timeoutMs = 5000): Promise<void> {
      return api.stopCurrentChildCall(id, callId, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    listModels(timeoutMs = 15000): Promise<SessionModelsView> {
      return api.listSessionModels(id, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    configure(update: SessionConfigureRequest, timeoutMs = 15000): Promise<SessionConfiguration> {
      return api.configureSession(id, update, AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]))
    },
    dispose(): void {
      lifetime.abort()
      api.dispose()
    },
  })
}
