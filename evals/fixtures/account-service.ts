import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'
import {MailDirectoryPeer} from '../../tests/fixtures/mail-directory.ts'
import type {ModelProfile} from '@berry/cloud-client/gateway'
import type {TurnDiscovery} from '@berry/cloud-client/turn'

/** Controlled HTTP peer for the packaged UI. This is not Better Auth acceptance. */
export async function accountService(options: {models?: readonly ModelProfile[]; relayProfiles?: TurnDiscovery['profiles']} = {}) {
  const accountId = randomUUID(), subject = randomUUID(), email = 'person@example.invalid'
  const mail = new MailDirectoryPeer(accountId)
  const state = {name: '', password: '', registered: false, verified: false, session: '', key: '', enrollment: null as Record<string, unknown> | null,
    verification: '', reset: '', dropLogout: false, unavailable: '', refuseMachine: false, sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    signups: 0, signins: 0, logouts: 0, rotations: 0, hosted: 0, errors: [] as string[],
    modelDiscoveries: 0, relayDiscoveries: 0, relayIssuances: 0,
    socialProof: null as {state: string; challenge: string} | null, socialExchanges: 0}
  const server = createServer((request, response) => {void (async () => {
    const url = new URL(request.url!, 'http://127.0.0.1'), chunks = await Array.fromAsync(request)
    const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    const bearer = request.headers.authorization?.slice(7)
    const reply = (body: unknown, status = 200) => {response.writeHead(status, {'content-type': 'application/json'}); response.end(JSON.stringify(body))}
    if (url.pathname === state.unavailable) {reply({}, 503); return}
    const user = () => ({id: subject, email, name: state.name, emailVerified: state.verified})
    const session = () => !!state.session && bearer === state.session
    const device = () => !!state.session && bearer === state.key
    if (url.pathname === '/api/auth/providers') {reply({providers: ['google'], applicationOrigin: 'https://app.example.test'}); return}
    if (url.pathname === '/api/auth/electron/token') {
      assert.ok(state.registered && state.verified && state.socialProof)
      assert.equal(input.state, state.socialProof.state)
      assert.equal(createHash('sha256').update(input.code_verifier).digest('base64url'), state.socialProof.challenge)
      assert.equal(input.token, 'a'.repeat(32)); assert.equal(bearer, undefined); assert.equal(request.headers.cookie, undefined)
      state.socialProof = null; state.socialExchanges++; state.session = 'session-' + randomUUID(); state.signins++
      response.setHeader('set-auth-token', state.session); reply({token: 'untrusted-response-body', user: user()}); return
    }
    if (url.pathname === '/api/auth/sign-up/email') {
      assert.equal(input.email, email); assert.ok(input.password.length >= 12)
      if (state.registered) {reply({code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'}, 422); return}
      state.registered = true; state.password = input.password; state.name = input.name; state.verification = randomUUID(); state.signups++
      reply({user: user(), token: null}); return
    }
    if (url.pathname === '/api/auth/send-verification-email') {assert.equal(input.email, email); state.verification = randomUUID(); reply({status: true}); return}
    if (url.pathname === '/verify') {
      assert.equal(url.searchParams.get('token'), state.verification); state.verification = ''; state.verified = true
      response.end('Email verified. Return to Berry to sign in.'); return
    }
    if (url.pathname === '/api/auth/request-password-reset') {assert.equal(input.email, email); state.reset = randomUUID(); reply({status: true}); return}
    if (url.pathname === '/reset-password' && request.method === 'POST') {
      assert.equal(input.token, state.reset); assert.ok(state.reset); state.reset = ''; state.password = input.newPassword; state.session = ''
      reply({status: true}); return
    }
    if (url.pathname === '/api/auth/sign-in/email') {
      if (!state.registered || input.email !== email || input.password !== state.password) {reply({code: 'INVALID_EMAIL_OR_PASSWORD'}, 401); return}
      if (!state.verified) {reply({code: 'EMAIL_NOT_VERIFIED'}, 403); return}
      state.session = 'fixture-session-' + randomUUID(); state.signins++
      response.setHeader('set-auth-token', state.session); reply({token: 'unsigned-fixture-token', user: user()}); return
    }
    if (url.pathname === '/api/auth/sign-out') {
      if (session()) {state.session = ''; state.logouts++}
      if (state.dropLogout) {state.dropLogout = false; response.destroy(); return}
      reply({success: true}); return
    }
    if (url.pathname === '/api/auth/get-session') {reply(session() ? {session: {expiresAt: state.sessionExpiresAt}, user: user()} : null); return}
    if (url.pathname === '/api/services/enrollment/v1') {const accepted = device() && !state.refuseMachine; reply(accepted ? state.enrollment : {}, accepted ? 200 : 401); return}
    if (url.pathname === '/api/services/models/v1/models') {
      if (!device()) {reply({}, 401); return}
      state.modelDiscoveries++
      reply({contract: 'berry-cloud-models-v1', enrollmentId: state.enrollment!.id, accountId, observedAt: new Date().toISOString(), models: options.models ?? []}); return
    }
    if (url.pathname === '/api/services/media/v1/relay') {
      if (!device()) {reply({}, 401); return}
      assert.equal(request.headers['x-berry-enrollment-id'], state.enrollment!.id)
      if (request.method !== 'GET') {
        state.relayIssuances++
        throw Error('This account fixture does not issue relay credentials or open media')
      }
      state.relayDiscoveries++
      reply({contract: 'berry-cloud-turn-discovery-v1', enrollmentId: state.enrollment!.id, accountId, profiles: options.relayProfiles ?? []}); return
    }
    if (url.pathname === '/api/services/mail/v1/mailboxes') {
      if (!device()) {reply({}, 401); return}
      // Desktop account journeys do not dispatch mail. Keep discovery explicit
      // across restart instead of failing this optional component with a 401.
      reply({contract: 'berry-cloud-mail-v1', enrollmentId: state.enrollment!.id, accountId,
        delivery: 'not-connected', mailboxes: [], profiles: []}); return
    }
    if (!session()) {reply({}, 401); return}
    if (url.pathname.startsWith('/api/services/account/v1/mailboxes') || url.pathname === '/api/services/account/v1/machines' && request.method === 'GET') {
      const result = mail.handle(url.pathname, request.method!, input)
      if (result.drop) {response.destroy(); return}
      reply(result.body, result.status); return
    }
    if (url.pathname === '/api/auth/update-user') {state.name = input.name; reply({status: true}); return}
    if (url.pathname === '/api/services/account/v1') {reply(request.method === 'POST' ? {id: accountId} : {account: {id: accountId},
      credits: {available: '1000000000', reserved: '0', charged: '0'}, periods: []}); return}
    if (url.pathname === '/api/services/account/v1/offers') {reply({offers: [], checkout: [], next: null}); return}
    if (url.pathname === '/api/services/account/v1/billing') {reply({mode: 'test', purchases: [], embedded: false}); return}
    if (url.pathname === '/api/services/account/v1/machines') {
      const machine = {id: input.id as string, accountId, kind: 'local' as const}
      if (!mail.machines.some(item => item.id === input.id)) mail.machines.push(machine)
      reply(machine); return
    }
    if (url.pathname === '/api/services/account/v1/enrollments' && request.method === 'GET') {reply(state.enrollment ? [state.enrollment] : []); return}
    if (/^\/api\/services\/account\/v1\/enrollments\/[^/]+$/.test(url.pathname) && request.method === 'GET') {
      reply(state.enrollment?.id === url.pathname.split('/').at(-1) ? state.enrollment : {}, state.enrollment?.id === url.pathname.split('/').at(-1) ? 200 : 404); return
    }
    if (url.pathname === '/api/services/account/v1/enrollments' || url.pathname.endsWith('/rotate')) {
      if (state.enrollment) assert.equal(input.expectedRevision, state.enrollment.revision)
      state.key = input.secret; state.rotations++
      state.enrollment = {id: input.id ?? state.enrollment!.id, machineId: input.machineId ?? state.enrollment!.machineId,
        accountId, revision: String(state.rotations), expiresAt: input.expiresAt, revokedAt: null, sessionBound: true}
      reply(state.enrollment); return
    }
    if (url.pathname.includes('hosted')) state.hosted++
    throw Error('Unexpected account fixture request: ' + url.pathname)
  })().catch(error => {state.errors.push(String(error)); response.writeHead(500); response.end('{}')})})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  return {origin: `http://127.0.0.1:${address.port}`, email, state, mail,
    async close() {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))}}
}
