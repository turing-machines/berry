import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {HostingPeer} from '../../tests/fixtures/hosting.ts'

/** Controlled account/ingress peer for the packaged client journey. It is not
 * Auth, CORS security, TLS, Fleet placement or gVisor qualification. */
export async function hostedAccountPeer(options: {unavailableFirstRenewal?: boolean} = {}) {
  const accountId = randomUUID(), machineId = randomUUID(), subject = randomUUID(), password = 'controlled-hosted-password', email = 'hosted@example.invalid'
  const hosting = new HostingPeer(accountId), sessions = new Map<string, number>(), enrollments = new Map<string, Record<string, unknown>>()
  const tickets = new Map<string, {session: string; expiresAt: number}>()
  const observations = {signins: 0, unavailableRenewals: 0, logouts: [] as number[], issuances: [] as {session: number; expiresAt: number}[], errors: [] as string[]}
  let route: {url: string; token: string} | undefined, origin = ''
  hosting.handle(new URL('https://fixture.invalid/api/hosted-machines'), 'POST', {id: machineId, profileRevision: hosting.profile!.revision})
  hosting.machines[0]!.hosting.observed = {phase: 'running', expiresAt: new Date(Date.now() + 3_600_000).toISOString()}
  const server = createServer((req, res) => {void (async () => {
    const url = new URL(req.url!, origin), authorization = req.headers.authorization?.slice(7) ?? ''
    if (url.pathname.startsWith('/api/machines/' + machineId + '/')) {
      res.setHeader('access-control-allow-origin', '*')
      if (req.method === 'OPTIONS') {res.writeHead(204, {'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST'}).end(); return}
      const ticket = tickets.get(authorization)
      if (!route || !ticket || !sessions.has(ticket.session) || Date.now() >= ticket.expiresAt) {res.writeHead(403, {'content-type': 'application/json'}).end('{"error":"Hosted access ended"}'); return}
      const bytes = Buffer.concat(await Array.fromAsync(req))
      if (options.unavailableFirstRenewal && !observations.unavailableRenewals && req.method === 'POST'
        && url.pathname.endsWith('/resources/account') && JSON.parse(bytes.toString()).action === 'machine-access') {
        observations.unavailableRenewals++
        res.writeHead(503, {'content-type': 'application/json'}).end('{"error":"Initial runtime is reopening"}'); return
      }
      const stopped = new AbortController(), abort = () => stopped.abort()
      res.once('close', abort); req.once('aborted', abort)
      try {
        const response = await fetch(route.url + url.pathname.slice(('/api/machines/' + machineId).length) + url.search,
          {method: req.method!, redirect: 'error', headers: {authorization: 'Bearer ' + route.token, 'content-type': 'application/json'},
            ...(bytes.length ? {body: bytes} : {}), signal: stopped.signal})
        res.writeHead(response.status, {'content-type': response.headers.get('content-type') ?? 'application/json'})
        if (response.body) await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res, {signal: stopped.signal})
        else res.end()
      } catch (error) {if (!stopped.signal.aborted) throw error}
      finally {res.off('close', abort); req.off('aborted', abort)}
      return
    }
    const bytes = Buffer.concat(await Array.fromAsync(req)), input = bytes.length ? JSON.parse(bytes.toString()) : {}
    const reply = (value: unknown, status = 200) => {res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(value))}
    const user = {id: subject, email, name: 'Hosted evaluator', emailVerified: true}
    if (url.pathname === '/api/auth/sign-in/email') {
      assert.equal(input.email, email); assert.equal(input.password, password)
      const session = 'controlled-session-' + randomUUID(); sessions.set(session, ++observations.signins)
      res.setHeader('set-auth-token', session); reply({user}); return
    }
    if (url.pathname === '/api/auth/sign-out') {
      if (sessions.has(authorization)) observations.logouts.push(sessions.get(authorization)!)
      sessions.delete(authorization); reply({success: true}); return
    }
    if (url.pathname === '/api/auth/get-session') {reply(sessions.has(authorization) ? {user, session: {expiresAt: new Date(Date.now() + 86400000).toISOString()}} : null); return}
    const device = [...enrollments.values()].find(e => e.secret === authorization && sessions.has(String(e.session)))
    const publicDevice = (e: Record<string, unknown>) => {const {secret: _secret, session: _session, ...value} = e; return value}
    if (url.pathname === '/api/device') {reply(device ? publicDevice(device) : {}, device ? 200 : 401); return}
    if (url.pathname === '/api/device/models') {
      reply(device ? {contract: 'berry-cloud-models-v1', enrollmentId: device.id, accountId, observedAt: new Date().toISOString(), models: []} : {}, device ? 200 : 401); return
    }
    if (!sessions.has(authorization)) {reply({}, 401); return}
    if (url.pathname === `/api/hosted-machines/${machineId}/access`) {
      const token = 'bha1.' + randomUUID(), expiresAt = Date.now() + (observations.issuances.length === 1 ? 65_000 : 299_000)
      tickets.set(token, {session: authorization, expiresAt}); observations.issuances.push({session: sessions.get(authorization)!, expiresAt})
      reply({contract: 'berry-hosted-connection-v1', origin, accountId, machineId, token, expiresAt}); return
    }
    if (url.pathname === '/api/hosting' || url.pathname === '/api/machines' || url.pathname.startsWith('/api/hosted-machines/')) {
      const result = hosting.handle(url, req.method!, input); reply(result.body, result.status); return
    }
    if (url.pathname === '/api/account') {reply(req.method === 'POST' ? {id: accountId} : {account: {id: accountId}, quotas: [], periods: []}); return}
    if (url.pathname === '/api/catalog') {reply({offers: [], meters: {}, checkout: [], next: null}); return}
    if (url.pathname === '/api/billing') {reply({mode: 'test', purchases: [], embedded: false}); return}
    if (url.pathname === '/api/local-machines') {reply({id: input.id, accountId, kind: 'local'}); return}
    if (/^\/api\/enrollments\/[^/]+$/.test(url.pathname) && req.method === 'GET') {
      const e = enrollments.get(url.pathname.split('/').at(-1)!); reply(e ? publicDevice(e) : {}, e ? 200 : 404); return
    }
    if (req.method === 'POST' && (url.pathname === '/api/enrollments' || /^\/api\/enrollments\/[^/]+\/rotate$/.test(url.pathname))) {
      const id = input.id ?? url.pathname.split('/').at(-2), previous = enrollments.get(id)
      if (previous) assert.equal(input.expectedRevision, previous.revision)
      else assert.equal(input.expectedRevision, undefined)
      const e = {id, accountId, machineId: input.machineId ?? previous!.machineId, secret: input.secret, session: authorization,
        expiresAt: input.expiresAt, revision: String(BigInt(String(previous?.revision ?? '0')) + 1n), revokedAt: null, sessionBound: true}
      enrollments.set(id, e); reply(publicDevice(e)); return
    }
    throw new Error('Unsupported controlled account path: ' + url.pathname)
  })().catch(error => {observations.errors.push(String(error)); if (res.headersSent) res.destroy(); else res.writeHead(500).end('{}')})})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  return {origin, accountId, machineId, email, password, observations,
    mount(value: {url: string; token: string}) {assert.equal(route, undefined); route = value},
    async close() {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))}}
}
