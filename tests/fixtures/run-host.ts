import {agUI} from '../../adapters/ag-ui/channel.ts'
import {Host, type HostOptions} from '../../host/host.ts'
import {http} from '../../server/http.ts'
import {Listener} from '../../server/listener.ts'
import type {ClientGrant} from '../../runtime/control/client.ts'
import {interrupted} from '../../utils/promise.ts'

type HostStart = HostOptions & Readonly<{
  authenticate(token: string): ClientGrant | undefined
  requestBytes: number
}>

// Exercise the real HTTP binding with a test-owned engine and loopback socket.
export async function runHost(start: HostStart, signal: AbortSignal, listening: (url: string, host: Host) => void): Promise<void> {
  const {authenticate, requestBytes, log} = start
  const host = await Host.open(start, signal)
  try {
    const handler = http({protocol: agUI, connect(token) {
      const grant = authenticate(token)
      return grant && host.runtime.connect(grant)
    }, requestBytes, ...(log && {log})})
    const listener = new Listener(handler, 'loopback', 0, undefined, log)
    try {
      signal.throwIfAborted()
      const url = await listener.listen()
      if (signal.aborted) return
      listening(url, host)
      try {await interrupted(listener.closed, signal)}
      catch (error) {if (!signal.aborted || error !== signal.reason) throw error}
    } finally {await listener.close()}
  } finally {await host.close()}
}
