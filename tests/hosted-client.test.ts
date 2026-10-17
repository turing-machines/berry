import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {Api, ApiError} from '../clients/shared/api.ts'
import {connection, hostedConnection} from '../clients/shared/connection.ts'

const scope = {origin: 'https://cloud.example.test', accountId: randomUUID(), machineId: randomUUID()}
const access = (expiresAt = Date.now() + 299_000, token = 'bha1.controlled.opening') => ({contract: 'berry-hosted-connection-v1', ...scope, token, expiresAt})
const signal = () => AbortSignal.timeout(10_000)

test('private service access separates owner and application credentials and refuses foreign issuance before browser custody', async () => {
  const serviceId = 'service:' + 'a'.repeat(64), incarnation = 3, origin = 'https://app-' + 'b'.repeat(48) + '.apps.example.test'
  for (const mode of ['ready', 'foreign-service', 'foreign-machine', 'owner-origin', 'expired', 'lost-custody']) {
    const original = access(), calls: {url: string; authorization: string | null; credentials: RequestCredentials | undefined}[] = []
    const api = new Api(hostedConnection(original, scope), async (url, init) => {
      calls.push({url: String(url), authorization: new Headers(init?.headers).get('authorization'), credentials: init?.credentials})
      if (calls.length === 1) {
        assert.deepEqual(JSON.parse(String(init?.body)), {serviceId, incarnation})
        return Response.json({machineId: scope.machineId, serviceId, incarnation, origin, clientOrigin: 'https://client.example.test',
          expiresAt: original.expiresAt - 1000, token: 'bapp.only-this-application',
          ...(mode === 'foreign-service' ? {serviceId: 'service:' + 'c'.repeat(64)} : {}),
          ...(mode === 'foreign-machine' ? {machineId: randomUUID()} : {}),
          ...(mode === 'owner-origin' ? {origin: scope.origin} : {}), ...(mode === 'expired' ? {expiresAt: Date.now() - 1} : {})})
      }
      assert.equal(init?.body, undefined); assert.equal(init?.redirect, 'error')
      if (mode === 'lost-custody') throw new TypeError('Receipt lost')
      return new Response(null, {status: 204})
    })
    if (mode === 'ready') assert.deepEqual(await api.serviceAccess(serviceId, incarnation, signal()), {url: origin + '/', expiresAt: original.expiresAt - 1000})
    else await assert.rejects(api.serviceAccess(serviceId, incarnation, signal()))
    assert.deepEqual(calls[0], {url: api.url + '/service-access', authorization: 'Bearer ' + original.token, credentials: 'omit'})
    assert.equal(calls.length, ['ready', 'lost-custody'].includes(mode) ? 2 : 1)
    if (calls[1]) assert.deepEqual(calls[1], {url: origin + '/.berry/access', authorization: 'Bearer bapp.only-this-application', credentials: 'include'})
    assert.equal(api.connection.token, original.token)
  }
})

test('application entry carries only the original one-use code and never replays a lost exchange', async () => {
  const proof = {contract: 'berry-hosted-signin-v1', ...scope, status: 'authorized', state: 's'.repeat(43), code: 'a'.repeat(32)}
  for (const mode of ['ready', 'authorized', 'foreign', 'lost']) {
    const calls: {path: string; body: unknown}[] = []
    const api = new Api(hostedConnection(access(), scope), async (url, init) => {
      assert.equal(init?.credentials, 'omit')
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer bha1.controlled.opening')
      const path = new URL(String(url)).pathname.split(scope.machineId + '/proxy')[1]!
      calls.push({path, body: JSON.parse(String(init?.body))})
      if (path === '/account-signin') return Response.json({...proof,
        ...(mode === 'ready' ? {status: 'ready'} : {}), ...(mode === 'foreign' ? {accountId: randomUUID()} : {})})
      if (mode === 'lost') throw new TypeError('Exchange response lost')
      return Response.json({phase: 'connected'})
    })
    if (mode === 'lost' || mode === 'foreign') await assert.rejects(api.authorizeHosted(signal()))
    else await api.authorizeHosted(signal())
    assert.deepEqual(calls[0], {path: '/account-signin', body: {}})
    assert.equal(calls.length, mode === 'ready' || mode === 'foreign' ? 1 : 2)
    if (calls[1]) assert.deepEqual(calls[1], {path: '/resources/account', body: {action: 'complete-signin', state: proof.state, code: proof.code}})
  }
})

test('hosted connections admit only the original mount and bounded credential profile', () => {
  const original = hostedConnection(access(), scope)
  assert.deepEqual(connection(original), original)
  assert.equal(original.sameHost, false)
  for (const value of [{...original, sameHost: true}, {...original, url: scope.origin}, {...original, url: original.url + '/'},
    {...original, url: original.url + '?token=leak'}, {...original, url: 'https://user:password@cloud.example.test/api/services/machines/v1/machines/' + scope.machineId + '/proxy'},
    {...original, url: original.url!.replace(scope.machineId, randomUUID())}, {...original, token: 'human-signed-session'},
    {...original, hosted: {...original.hosted, extra: true}}]) assert.throws(() => connection(value))
  assert.throws(() => hostedConnection({...access(), accountId: randomUUID()}, scope))
  assert.throws(() => connection({url: original.url, token: 'a'.repeat(32)}))
  assert.deepEqual(connection({url: 'https://machine.example.test', token: 'a'.repeat(32)}), {url: 'https://machine.example.test', token: 'a'.repeat(32)})
})

test('renewal uses one private account action and replaces only the original mounted transport credential', async () => {
  const calls: {url: string; authorization: string | null; body: unknown}[] = [], replacement = access(Date.now() + 299_000, 'bha1.controlled.host-session')
  const api = new Api(hostedConnection(access(), scope), async (url, init) => {
    assert.equal(init?.credentials, 'omit'); assert.equal(init?.redirect, 'error')
    calls.push({url: String(url), authorization: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : null})
    await delay(5)
    return Response.json(init?.method === 'POST' ? replacement : {ready: true})
  })
  const [a, b] = await Promise.all([api.renewHosted(signal()), api.renewHosted(signal())])
  assert.equal(a, b); assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], {url: api.url + '/resources/account', authorization: 'Bearer bha1.controlled.opening', body: {action: 'machine-access', id: scope.machineId}})
  assert.equal(api.connection.token, replacement.token)
  await api.resource('account', signal())
  assert.equal(calls[1]!.authorization, 'Bearer ' + replacement.token)
})

test('expired transport cannot send observations, renewal or a mutation', async () => {
  let requests = 0
  const api = new Api(hostedConnection(access(Date.now() + 20), scope), async () => {requests++; return Response.json({})})
  await delay(30)
  for (const use of [() => api.resource('account', signal()), () => api.resource('account', signal(), {action: 'signin'}), () => api.renewHosted(signal())]) {
    await assert.rejects(use, e => e instanceof ApiError && e.status === 401)
  }
  assert.equal(requests, 0)
})

test('hosted ticket renewal observes its bounded startup allowance without replaying other actions', {timeout: 15000}, async () => {
  let attempts = 0
  const replacement = access(Date.now() + 299_000, 'bha1.controlled.reopened')
  const api = new Api(hostedConnection(access(), scope), async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), {action: 'machine-access', id: scope.machineId})
    return ++attempts <= 3 ? Response.json({error: 'Runtime is reopening'}, {status: 503}) : Response.json(replacement)
  })
  const [first, second] = await Promise.all([api.renewHosted(signal()), api.renewHosted(signal())])
  assert.equal(first, second); assert.equal(first.token, replacement.token); assert.equal(attempts, 4)
  for (const action of ['signin', 'complete-signin', 'checkout']) {
    let requests = 0
    const refused = new Api(hostedConnection(access(), scope), async () => {
      requests++; return Response.json({error: 'Unavailable'}, {status: 503})
    })
    await assert.rejects(refused.resource('account', signal(), {action}), e => e instanceof ApiError && e.status === 503)
    assert.equal(requests, 1)
  }
})

test('foreign or lost renewal never changes the credential or repeats the private POST', async () => {
  for (const kind of ['foreign', 'lost', 'cancelled', 'denied']) {
    const original = hostedConnection(access(), scope), cancel = new AbortController()
    let requests = 0
    const api = new Api(original, async () => {
      requests++
      if (kind === 'lost') throw new TypeError('Response lost after issuance')
      if (kind === 'denied') return Response.json({error: 'Original account authority refused'}, {status: 403})
      if (kind === 'cancelled') cancel.abort(new Error('View closed'))
      return Response.json({...access(), ...(kind === 'foreign' ? {machineId: randomUUID()} : {})})
    })
    await assert.rejects(api.renewHosted(cancel.signal))
    assert.deepEqual(api.connection, original); assert.equal(requests, 1)
  }
})
