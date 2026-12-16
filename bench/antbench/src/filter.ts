import {createServer, request, type Server} from 'node:http'
import {connect} from 'node:net'

// The world answers its result route to any ant credential. Seats therefore
// reach it only through this relay, which serves the four agent routes.
const routes = new Map([['/v1/observe', 'GET'], ['/v1/ready', 'POST'], ['/v1/action', 'POST'], ['/v1/advertise', 'POST']])

export function allowedRoute(method: string | undefined, url: string | undefined): boolean {
  return routes.get((url ?? '').split('?', 1)[0]!) === method
}

export type FilterCounts = {relayed: Record<string, number>; refused: Record<string, number>}
export type EgressCounts = {tunnelled: Record<string, number>; refused: Record<string, number>}

export function worldFilter(upstream: {host: string; port: number}, counts: FilterCounts): Server {
  return createServer((incoming, outgoing) => {
    const path = (incoming.url ?? '').split('?', 1)[0]!.slice(0, 64)
    if (!allowedRoute(incoming.method, incoming.url)) {
      const key = incoming.method + ' ' + path
      counts.refused[key] = (counts.refused[key] ?? 0) + 1
      incoming.resume()
      outgoing.writeHead(404).end()
      return
    }
    counts.relayed[path] = (counts.relayed[path] ?? 0) + 1
    const headers = Object.fromEntries(['authorization', 'content-type', 'content-length']
      .flatMap(name => incoming.headers[name] === undefined ? [] : [[name, incoming.headers[name]!]]))
    const relay = request({...upstream, method: incoming.method, path: incoming.url, headers, timeout: 60_000}, answer => {
      outgoing.writeHead(answer.statusCode ?? 502, {'content-type': answer.headers['content-type'] ?? 'application/json'})
      answer.pipe(outgoing)
    })
    relay.once('timeout', () => relay.destroy(new Error('World did not answer')))
    relay.once('error', () => {if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end()})
    incoming.pipe(relay)
  })
}

export function allowedTunnel(target: string | undefined, hosts: ReadonlySet<string>): boolean {
  const match = /^([a-z0-9.-]+):443$/.exec(target ?? '')
  return match !== null && hosts.has(match[1]!)
}

/**
 * The seats' only way out besides the world: a CONNECT proxy for the model
 * provider's hosts. `via` names a proxy this host itself must use, if any.
 */
export function egressFilter(hosts: ReadonlySet<string>, via: URL | undefined, counts: EgressCounts): Server {
  const refuse = (key: string) => {counts.refused[key] = (counts.refused[key] ?? 0) + 1}
  return createServer((incoming, outgoing) => {
    refuse(incoming.method + ' ' + (incoming.url ?? '').slice(0, 64))
    incoming.resume()
    outgoing.writeHead(403).end()
  }).on('connect', (incoming, client, head) => {
    const target = incoming.url ?? ''
    client.on('error', () => {})
    if (!allowedTunnel(target, hosts)) {
      refuse('CONNECT ' + target.slice(0, 64))
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    counts.tunnelled[target] = (counts.tunnelled[target] ?? 0) + 1
    const [host, port] = target.split(':') as [string, string]
    const remote = via ? connect(Number(via.port || 80), via.hostname) : connect(Number(port), host)
    const fail = () => {client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); remote.destroy()}
    remote.setTimeout(30_000, fail).once('error', fail).once('connect', () => {
      const open = () => {
        remote.setTimeout(0).off('error', fail).on('error', () => client.destroy())
        client.on('close', () => remote.destroy()); remote.on('close', () => client.destroy())
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) remote.write(head)
        remote.pipe(client); client.pipe(remote)
      }
      if (!via) return open()
      // The onward proxy must accept the same tunnel before the seat hears success.
      remote.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
      let answer = Buffer.alloc(0)
      const read = (chunk: Buffer) => {
        answer = Buffer.concat([answer, chunk])
        const end = answer.indexOf('\r\n\r\n')
        if (end < 0) return answer.length > 8192 ? fail() : undefined
        remote.off('data', read)
        if (!/^HTTP\/1\.[01] 200\b/.test(answer.toString('latin1', 0, 16))) return fail()
        remote.pause(); remote.unshift(answer.subarray(end + 4)); open()
      }
      remote.on('data', read)
    })
  })
}
