import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {BrowserAccount} from '../clients/app/src/browser-account.ts'
import type {HostedMachine, Machine} from '@berry/cloud-client/machines'

const cloud = 'https://account.example.test', web = 'https://app.example.test'

test('browser account observations cannot mutate account presentation or server selection', t => {
  const account = new BrowserAccount(cloud, web, {read: async () => null, write: async () => {}},
    (async () => {throw new Error('Observation must not perform a request')}) as typeof fetch)
  t.after(() => account.close())
  const initial = account.snapshot()
  assert.equal(account.snapshot(), initial)
  assert.throws(() => {(initial as {authenticated: boolean}).authenticated = true}, TypeError)
  assert.throws(() => {(initial.value.server as {origin: string}).origin = 'https://replacement.example.test'}, TypeError)
  assert.equal(account.canSelectServer(), true)
  assert.equal(account.snapshot().value.origin, cloud)
})

function fixture() {
  const stored = new Map<string, string>(), requests: {path: string; method: string; data: unknown; session: string | null}[] = []
  const id = randomUUID(), sessionId = randomUUID(), secret = 'must-never-be-stored-or-published', price = 'price_fixture'
  let signedIn = false, lost = false, changed = false, lostSignout = false, refusedChange = false
  let machines: readonly Machine[] = [], detail: HostedMachine | undefined
  const storage = {read: async (key: string) => stored.get(key) ?? null, write: async (key: string, value: string) => {stored.set(key, value)}}
  const request = (async (url, init) => {
    const path = new URL(String(url)).pathname, method = init?.method ?? 'GET', headers = new Headers(init?.headers)
    assert.equal(init?.credentials, 'include'); assert.equal(init?.redirect, 'error'); assert.equal(headers.has('authorization'), false)
    const data = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({path, method, data, session: headers.get('x-berry-session-id')})
    if (path === '/api/auth/get-session') return Response.json(signedIn ? {user: {id, name: 'Person', email: 'person@example.test', emailVerified: true},
      session: {id: sessionId, expiresAt: new Date(Date.now() + 3600000).toISOString(), token: secret}} : null)
    if (path === '/api/auth/sign-in/email') {signedIn = true; return Response.json({token: secret})}
    if (path === '/api/auth/sign-up/email' || path === '/api/auth/send-verification-email' || path === '/api/auth/request-password-reset') return Response.json({success: true})
    if (path === '/api/auth/reset-password') {signedIn = false; return Response.json({status: true})}
    assert.equal(headers.get('x-berry-session-id'), sessionId)
    if (changed) return Response.json({error: 'session changed'}, {status: 401})
    if (path === '/api/auth/sign-out') {if (lostSignout) throw new TypeError('unknown signout'); signedIn = false; return Response.json({success: true})}
    if (path === '/api/services/account/v1') return Response.json({account: {id}, credits: {available: '0', reserved: '0', charged: '0'}, periods: []})
    if (path === '/api/services/account/v1/offers') return Response.json({offers: [], checkout: [], next: null})
    if (path === '/api/services/account/v1/billing') return Response.json({purchases: [], mode: 'test', embedded: true})
    if (path === '/api/services/account/v1/export') return Response.json({contract: 'berry-account-export-v1', accountId: id, section: new URL(String(url)).searchParams.get('section'), items: [], next: null})
    if (path === '/api/services/account/v1/closure') {if (lost) throw new TypeError('unknown closure outcome'); return Response.json({closure: method === 'DELETE' ? null : {id: data.id}})}
    if (path === '/api/services/account/v1/billing/checkouts') {if (lost) throw new TypeError('unknown effect'); return Response.json({id: data.id})}
    if (path === '/api/services/account/v1/billing/changes') {if (refusedChange) return Response.json({error: 'stale'}, {status: 409}); if (lost) throw new TypeError('unknown subscription effect'); return Response.json({id: data.id, phase: 'prepared'})}
    if (path === '/api/services/account/v1/billing/refresh') return Response.json({scheduled: true})
    if (path === '/api/services/account/v1/hosting') return Response.json({profile: null})
    if (path === '/api/services/account/v1/machines' && method === 'GET') return Response.json(machines)
    if (path === '/api/services/account/v1/application') return detail ? Response.json(detail, {status: 202}) : Response.json({}, {status: 409})
    if (detail && path === `/api/services/account/v1/machines/${detail.id}/hosting`) return Response.json(detail)
    if (detail && path === `/api/services/account/v1/machines/${detail.id}/access`) return Response.json({contract: 'berry-hosted-connection-v1', origin: cloud,
      accountId: id, machineId: detail.id, token: 'bha1.isolated-transport-ticket', expiresAt: Date.now() + 300000})
    if (path === '/api/auth/update-user') return Response.json({success: true})
    throw new Error('Unexpected route: ' + path)
  }) as typeof fetch
  const account = new BrowserAccount(cloud, web, storage, request)
  return {account, storage, stored, requests, id, secret, price, request,
    setMachines: (value: readonly Machine[], selected?: HostedMachine) => {machines = value; detail = selected},
    refuseChange: () => {refusedChange = true}, setLost: (value = true) => {lost = value}, setChanged: () => {changed = true}, setLostSignout: (value: boolean) => {lostSignout = value}}
}
const signin = (account: BrowserAccount) => account.act({action: 'signin', email: 'person@example.test', password: 'isolated-password'})

test('optional sign-in discovery cannot block email sign-in or revoke the resulting session', async t => {
  const f = fixture(), reply = Promise.withResolvers<Response>()
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, init) => {
    if (new URL(String(url)).pathname === '/api/auth/providers') {
      assert.equal(new Headers(init?.headers).has('x-berry-session-id'), false)
      return reply.promise
    }
    return f.request(url, init)
  }) as typeof fetch)
  t.after(() => {reply.resolve(Response.json({}, {status: 503})); account.close(); f.account.close()})
  await account.act({action: 'session'})
  const before = account.snapshot(), pending = account.act({action: 'providers'})
  assert.equal(account.snapshot(), before, 'An optional read cannot occupy account mutation or change presentation')
  await signin(account)
  await account.act({action: 'refresh'})
  const signedIn = account.snapshot()
  assert.equal(signedIn.authenticated, true)
  reply.resolve(Response.json({}, {status: 401}))
  assert.equal(await pending, undefined)
  assert.equal(account.snapshot(), signedIn, 'A failed public discovery response is not evidence of revoked session authority')
})

test('unavailable sign-in discovery preserves the original signed-out entry', async t => {
  const account = new BrowserAccount(cloud, web, {read: async () => null, write: async () => {}},
    (async url => new URL(String(url)).pathname === '/api/auth/get-session' ? Response.json(null) : Promise.reject(new TypeError('Controlled offline provider discovery'))) as typeof fetch)
  t.after(() => account.close())
  await account.act({action: 'session'})
  const entry = account.snapshot()
  assert.equal(await account.act({action: 'providers'}), undefined)
  assert.equal(account.snapshot(), entry)
  assert.equal(entry.value.phase, 'signed-out')
})

test('verified account entry and sign-out finish while commercial observations remain blocked', {timeout: 15000}, async t => {
  const f = fixture(), held = Promise.withResolvers<void>(), started = new Set<string>()
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, init) => {
    const path = new URL(String(url)).pathname
    if (['/api/services/account/v1/offers', '/api/services/account/v1/billing'].includes(path)) {started.add(path); await held.promise}
    return f.request(url, init)
  }) as typeof fetch)
  t.after(() => {held.resolve(); account.close(); f.account.close()})
  await signin(account)
  assert.equal(account.snapshot().authenticated, true)
  assert.equal(account.snapshot().value.accountId, f.id)
  assert.equal(account.snapshot().working, false, 'Commercial loading cannot disable account actions')
  assert.equal(account.snapshot().loadingDetails, true)
  assert.deepEqual([...started].sort(), ['/api/services/account/v1/billing', '/api/services/account/v1/offers'], 'Independent observations start concurrently')
  assert.equal(account.snapshot().value.billing, null)
  assert.equal(f.requests.some(item => item.path === '/api/services/account/v1/application'), false, 'Account entry allocates no machine')
  await account.act({action: 'disconnect'})
  const signedOut = account.snapshot()
  assert.equal(signedOut.authenticated, false)
  assert.equal(signedOut.value.phase, 'signed-out')
  held.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(account.snapshot(), signedOut, 'Late commercial replies must not repopulate a signed-out account')
})

test('a failed billing projection does not discard the session or the independent catalog', async t => {
  const f = fixture()
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, init) => {
    if (new URL(String(url)).pathname === '/api/services/account/v1/billing') throw new TypeError('controlled billing outage')
    return f.request(url, init)
  }) as typeof fetch)
  t.after(() => {account.close(); f.account.close()})
  await signin(account)
  await account.act({action: 'refresh'})
  assert.equal(account.snapshot().authenticated, true)
  assert.equal(account.snapshot().value.profile?.name, 'Person')
  assert.deepEqual(account.snapshot().value.catalog?.offers, [])
  assert.equal(account.snapshot().value.billing, null)
  assert.equal(account.snapshot().loadingDetails, false)
  assert.match(account.snapshot().detailsError, /billing details/)
  await account.act({action: 'disconnect'})
  assert.equal(account.snapshot().value.phase, 'signed-out')
})

test('logout retires a blocked machine opening without waiting or following its late provisioning receipt', {timeout: 15000}, async t => {
  const f = fixture(), held = Promise.withResolvers<void>(), opening = Promise.withResolvers<void>()
  const machine: HostedMachine = {id: randomUUID(), accountId: f.id, kind: 'hosted', region: 'us-test', desired: 'running', revision: '1', epoch: '1', refusal: null,
    hosting: {profileRevision: null, storageMiB: 1024, resources: {memoryMiB: 512, cpuMillis: 100, cpuLimitMillis: 1000}, observed: null}}
  f.setMachines([], machine)
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, init) => {
    // Capture the real response, then lose its acknowledgement. Cancellation is
    // not proof the original provisioning operation did not happen.
    const response = await f.request(url, init)
    if (new URL(String(url)).pathname === '/api/services/account/v1/application') {opening.resolve(); await held.promise}
    return response
  }) as typeof fetch)
  t.after(() => {held.resolve(); account.close(); f.account.close()})
  await signin(account)
  const pending = account.act({action: 'open'})
  await opening.promise
  assert.equal(account.snapshot().working, false)
  assert.equal(await account.act({action: 'open'}), undefined, 'Concurrent entry cannot submit another request')
  await account.act({action: 'disconnect'})
  assert.equal(account.snapshot().value.phase, 'signed-out')
  held.resolve()
  assert.equal(await pending, undefined)
  assert.equal(f.requests.filter(item => item.path === '/api/services/account/v1/application').length, 1)
  assert.equal(f.requests.filter(item => item.path.includes('/api/services/account/v1/machines/')).length, 0)
})

test('transient session observation loss retains verified presentation but a definitive refusal clears it', async t => {
  const f = fixture()
  let offline = false
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, init) => {
    if (offline) throw new TypeError('controlled network loss')
    return f.request(url, init)
  }) as typeof fetch)
  t.after(() => {account.close(); f.account.close()})
  await signin(account)
  offline = true
  await account.act({action: 'session'})
  assert.equal(account.snapshot().authenticated, true)
  assert.equal(account.snapshot().connected, false)
  assert.equal(account.snapshot().value.accountId, f.id)
  assert.equal(account.canSelectServer(), false, 'Transport loss cannot clear known session custody')
  offline = false; f.setChanged()
  await account.act({action: 'session'})
  assert.equal(account.snapshot().authenticated, false)
  assert.equal(account.snapshot().value.phase, 'expired')
  assert.equal(account.snapshot().value.accountId, undefined)
})

test('browser account captures an action before waiting for the saved server', async t => {
  const f = fixture()
  t.after(() => f.account.close())
  const input = {action: 'verify', email: 'original@example.test'}
  const pending = f.account.act(input)
  input.action = 'reset'
  input.email = 'replacement@example.test'
  await pending
  assert.deepEqual(f.requests.map(request => [request.path, request.data]), [
    ['/api/auth/send-verification-email', {email: 'original@example.test', callbackURL: web}],
  ], 'An accepted verification intent must not become an unrequested password reset')
})

test('closing a browser account during storage prevents a later request from starting', async () => {
  const held = Promise.withResolvers<string | null>()
  let requests = 0
  const account = new BrowserAccount(cloud, web, {read: () => held.promise, write: async () => {}},
    (async () => {requests++; return Response.json(null)}) as typeof fetch)
  const pending = account.act({action: 'session'})
  account.close()
  held.resolve(null)
  await pending
  assert.equal(requests, 0)
})

test('closing during the sign-out marker read cannot restore retired session custody', async t => {
  const f = fixture()
  t.after(() => f.account.close())
  await signin(f.account)
  const held = Promise.withResolvers<string | null>(), reading = Promise.withResolvers<void>()
  const account = new BrowserAccount(cloud, web, {
    read: key => key.endsWith('/signout') ? (reading.resolve(), held.promise) : f.storage.read(key),
    write: f.storage.write,
  }, f.request)
  t.after(() => account.close())
  const pending = account.act({action: 'session'})
  await reading.promise
  account.close()
  held.resolve(null)
  await pending
  assert.equal(account.canSelectServer(), true, 'Retired cookie-session identity must remain released')
})

test('account records and closure use the current session without retaining the confirmation password or replaying a lost effect', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account)
  const page = await f.account.act({action: 'account-export', section: 'profile', after: ''})
  assert.deepEqual(page, {contract: 'berry-account-export-v1', accountId: f.id, section: 'profile', items: [], next: null})
  const id = randomUUID(), password = 'private-close-password'
  f.setLost(); assert.equal(await f.account.act({action: 'close-account', id, password}), undefined)
  await f.account.act({action: 'refresh'})
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/closure').length, 1)
  assert.ok(!JSON.stringify([...f.stored, f.account.snapshot()]).includes(password))
  f.setLost(false); assert.deepEqual(await f.account.act({action: 'close-account', id, password}), {closure: {id}})
  assert.deepEqual(await f.account.act({action: 'withdraw-closure', id}), {closure: null})
  f.setChanged(); await f.account.act({action: 'account-export', section: 'profile', after: ''})
  assert.equal(f.account.snapshot().authenticated, false)
})

test('application entry follows the server destination and polls only the accepted machine without another provisioning request', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account)
  const machine: HostedMachine = {id: randomUUID(), accountId: f.id, kind: 'hosted', region: 'us-test', desired: 'running', revision: '1', epoch: '1', refusal: null,
    hosting: {profileRevision: null, storageMiB: 1024, resources: {memoryMiB: 512, cpuMillis: 100, cpuLimitMillis: 1000}, observed: null}}
  f.setMachines([], machine)
  assert.deepEqual(await f.account.act({action: 'open'}), {status: 'starting', machineId: machine.id})
  assert.deepEqual(await f.account.act({action: 'open-status', id: machine.id}), {status: 'starting', machineId: machine.id})
  f.setMachines([], {...machine, hosting: {...machine.hosting, observed: {phase: 'running', expiresAt: new Date(Date.now() + 60000).toISOString()}}})
  const result = await f.account.act({action: 'open-status', id: machine.id}) as {status: string; connection: {accountId: string; machineId: string}}
  assert.equal(result.status, 'ready'); assert.equal(result.connection.accountId, f.id); assert.equal(result.connection.machineId, machine.id)
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/application').length, 1)
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/machines' && r.method === 'GET').length, 0, 'The client must not independently choose from the directory')
  assert.ok(!JSON.stringify({stored: [...f.stored], state: f.account.snapshot()}).includes('isolated-transport-ticket'))
  f.setMachines([], {...machine, accountId: randomUUID()})
  assert.equal(await f.account.act({action: 'open-status', id: machine.id}), undefined)
  assert.equal(f.requests.filter(r => r.path.endsWith('/access')).length, 1)
  f.setMachines([], machine); f.setChanged()
  assert.equal(await f.account.act({action: 'open-status', id: machine.id}), undefined)
  assert.equal(f.account.snapshot().authenticated, false)
})

test('browser uses cookie custody and existing account data without creating a machine', async t => {
  const f = fixture(); t.after(() => f.account.close())
  await f.account.act({action: 'session'})
  assert.equal(f.account.snapshot().value.phase, 'signed-out')
  await signin(f.account)
  assert.equal(f.account.snapshot().authenticated, true)
  assert.equal(f.account.snapshot().value.access, null, 'A browser account is not machine authorization')
  assert.equal(f.account.snapshot().value.machineId, undefined)
  await f.account.act({action: 'machines-refresh'})
  assert.equal(f.account.snapshot().value.hosting?.fresh, true)
  assert.equal(f.account.snapshot().value.hosting?.data?.profile, null)
  const observed = f.account.snapshot().value.hosting?.data
  await f.account.act({action: 'refresh'})
  assert.deepEqual(f.account.snapshot().value.hosting?.data, observed)
  assert.equal(f.account.snapshot().value.hosting?.fresh, false, 'Account refresh retains but does not requalify machine observations')
  assert.ok(f.requests.every(r => r.method === 'GET' || r.path === '/api/auth/sign-in/email'))
  assert.ok(!JSON.stringify(f.account.snapshot()).includes(f.secret))
  assert.ok([...f.stored.values()].every(value => value === 'null'))
  await f.account.act({action: 'disconnect'})
  assert.equal(f.account.snapshot().authenticated, false)
  assert.equal(f.account.snapshot().value.phase, 'signed-out')
})

test('subscription changes retain their account-scoped identity across lost replies and reload without automatic redispatch', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account)
  const proposal = {id: randomUUID(), subscriptionId: 'sub_fixture', expected: `sha256:${'a'.repeat(64)}`, change: 'cancel' as const}
  f.setLost(); await f.account.act({action: 'subscription', ...proposal})
  assert.deepEqual(f.account.snapshot().value.pendingSubscription, proposal)
  const second = new BrowserAccount(cloud, web, f.storage, f.request); t.after(() => second.close())
  await second.act({action: 'session'}); assert.deepEqual(second.snapshot().value.pendingSubscription, proposal)
  await second.act({action: 'subscription', ...proposal, id: randomUUID()})
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/billing/changes').length, 1)
  f.setLost(false); await second.act({action: 'subscription', ...proposal})
  assert.equal(second.snapshot().value.pendingSubscription, null)
  const requests = f.requests.filter(r => r.path === '/api/services/account/v1/billing/changes')
  assert.equal(requests.length, 2); assert.deepEqual(requests[0]!.data, requests[1]!.data)
  await second.act({action: 'billing-refresh'})
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/billing/changes').length, 2)
})

test('lost purchase retains its original account-scoped intent across reload and observation never replays it', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account)
  const id = randomUUID(); f.setLost()
  await f.account.act({action: 'checkout', id, priceId: f.price})
  assert.deepEqual(f.account.snapshot().value.pendingPurchase, {id, priceId: f.price})
  const second = new BrowserAccount(cloud, web, f.storage, f.request); t.after(() => second.close())
  await second.act({action: 'session'})
  assert.deepEqual(second.snapshot().value.pendingPurchase, {id, priceId: f.price})
  await second.act({action: 'checkout', id: randomUUID(), priceId: f.price})
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/billing/checkouts').length, 1)
  await second.act({action: 'checkout', id, priceId: f.price})
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/billing/checkouts').length, 2)
  assert.ok([...f.stored.values()].every(value => !value.includes(f.secret) && !value.includes('isolated-password')))
})

test('changed ambient session refuses the original action and closes account entry', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account)
  f.setChanged(); await f.account.act({action: 'profile', name: 'New name'})
  assert.equal(f.account.snapshot().authenticated, false)
  assert.equal(f.account.snapshot().value.phase, 'expired')
  assert.equal(f.requests.filter(r => r.path === '/api/auth/update-user').length, 1)
})

test('closing the browser owner fences a late observation', async () => {
  let finish!: (value: Response) => void
  const request = (() => new Promise<Response>(resolve => {finish = resolve})) as typeof fetch
  const account = new BrowserAccount(cloud, web, {read: async () => null, write: async () => {}}, request)
  const pending = account.act({action: 'session'})
  await new Promise(resolve => setImmediate(resolve)); account.close()
  finish(Response.json(null)); await pending
  assert.equal(account.snapshot().authenticated, false)
  assert.equal(account.snapshot().value.phase, 'saved')
})

test('verification and recovery use the common routes without claiming sign-in or machine allocation', async t => {
  const f = fixture(); t.after(() => f.account.close()); await f.account.act({action: 'session'})
  for (const action of ['signup', 'verify', 'reset']) {
    await f.account.act({action, email: 'person@example.test', password: 'isolated-password', name: 'Person'})
    assert.equal(f.account.snapshot().authenticated, false)
    assert.equal(f.account.snapshot().value.feedback, 'success')
  }
  assert.deepEqual(f.requests[1]!.data, {email: 'person@example.test', name: 'Person', password: 'isolated-password', callbackURL: web})
  assert.ok([...f.stored.values()].every(value => value === 'null'))
})


test('uncertain logout keeps account hidden across reload; only explicit retry completes the original signout', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account); f.setLostSignout(true)
  await f.account.act({action: 'disconnect'})
  assert.equal(f.account.snapshot().authenticated, false)
  const next = new BrowserAccount(cloud, web, f.storage, f.request); t.after(() => next.close())
  await next.act({action: 'session'})
  assert.equal(next.snapshot().signingOut, true); assert.equal(next.snapshot().authenticated, false)
  assert.equal(f.requests.filter(r => r.path === '/api/auth/sign-out').length, 1)
  f.setLostSignout(false); await next.act({action: 'disconnect'})
  assert.equal(next.snapshot().value.phase, 'signed-out'); assert.equal(next.snapshot().signingOut, false)
})

test('password recovery never retains token or password, grants no machine and sends only an explicit reset', async t => {
  const f = fixture(); t.after(() => f.account.close())
  await f.account.act({action: 'session'})
  await f.account.act({action: 'reset-password', token: 'isolated-token', password: 'replacement-password'})
  assert.equal(f.account.snapshot().authenticated, false)
  assert.equal(f.account.snapshot().value.feedback, 'success')
  assert.equal(f.requests.filter(r => r.path === '/api/auth/reset-password').length, 1)
  const kept = JSON.stringify({stored: [...f.stored], state: f.account.snapshot()})
  assert.ok(!kept.includes('isolated-token') && !kept.includes('replacement-password'))
  await f.account.act({action: 'refresh'})
  assert.equal(f.requests.filter(r => r.path === '/api/auth/reset-password').length, 1)
})


test('an unavailable developer origin can be corrected without forgetting a known session or retrying an effect', async t => {
  const f = fixture(), absent = 'https://offline.example.test'
  const account = new BrowserAccount(cloud, web, f.storage, (async (url, input) => {
    if (new URL(String(url)).origin === absent) throw new TypeError('offline')
    return f.request(url, input)
  }) as typeof fetch)
  t.after(() => {account.close(); f.account.close()})
  await account.act({action: 'session'})
  await account.act({action: 'select-server', origin: absent, version: 0})
  assert.equal(account.snapshot().value.phase, 'unavailable'); assert.equal(account.canSelectServer(), true)
  await account.act({action: 'select-server', origin: cloud, version: 1})
  assert.equal(account.snapshot().value.phase, 'signed-out')
  await signin(account); assert.equal(account.canSelectServer(), false)
  await account.act({action: 'select-server', origin: absent, version: 2})
  assert.equal(account.snapshot().value.origin, cloud)
})

test('a definitive stale subscription refusal clears only that saved proposal and lets the user choose again', async t => {
  const f = fixture(); t.after(() => f.account.close()); await signin(f.account); f.refuseChange()
  for (let i = 0; i < 2; i++) {
    await f.account.act({action: 'subscription', id: randomUUID(), subscriptionId: 'sub_fixture', expected: `sha256:${'a'.repeat(64)}`, change: 'cancel'})
    assert.equal(f.account.snapshot().value.pendingSubscription, null)
  }
  assert.equal(f.requests.filter(r => r.path === '/api/services/account/v1/billing/changes').length, 2)
})
