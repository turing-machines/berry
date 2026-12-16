import {STATUS_CODES} from 'node:http'
import {WebSocketServer} from 'ws'
import type {Client} from '../runtime/control/client.ts'
import {audioAccess} from '../adapters/audio/handshake.ts'
import {audioWire} from '../adapters/audio/pcm.ts'
import type {AudioResource} from '../adapters/realtime-audio/audio.ts'
import {WebSocketDuplex} from '../adapters/websocket/duplex.ts'
import {requestOrigin} from './admission.ts'
import type {UpgradeHandler} from './listener.ts'
import {originalCall} from './session-api.ts'
import {queryArguments, HTTPError, refusal} from './request.ts'
import {matchRoute} from './routes.ts'

// Upgrade only the original admitted Call on the authenticated session.
// The credential is offered as a subprotocol and is never echoed or put in a URL.
export function audioUpgrade(audio: AudioResource, connect: (token: string) => Client | undefined, lifetime: AbortSignal,
  clientOrigin?: string): UpgradeHandler {
  const server = new WebSocketServer({noServer: true, clientTracking: false, maxPayload: audioWire.queueBytes,
    handleProtocols: () => audioWire.protocol})
  return async (request, socket, head, port) => {
    let client: Client | undefined
    try {
      lifetime.throwIfAborted()
      requestOrigin(request, port, clientOrigin)
      const route = matchRoute(request.method ?? '', request.url ?? '')
      if (route?.id !== 'audio') throw new HTTPError(404, 'Unknown audio route')
      const call = originalCall(queryArguments(route.search))
      const grant = audioAccess(request.headers['sec-websocket-protocol'])
      if (!grant?.token) throw new HTTPError(401, 'Audio requires a runtime bearer')
      client = connect(grant.token)
      if (!client) throw new HTTPError(401, 'Invalid runtime credential')
      const session = route.session
      await client.readSession(session, lifetime)
      const connection = audio.connection(session, call)
      if (socket.destroyed) return
      let serving: Promise<void> | undefined
      server.handleUpgrade(request, socket, head, peer => {
        const wire = new WebSocketDuplex(peer, lifetime, audioWire.queueBytes)
        serving = connection.connect(wire, lifetime).catch(error => wire.close(error)).finally(() => wire.closed)
      })
      await serving
    } catch (error) {
      const {status} = refusal(error)
      socket.end('HTTP/1.1 ' + status + ' ' + STATUS_CODES[status] + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    } finally {client?.dispose()}
  }
}
