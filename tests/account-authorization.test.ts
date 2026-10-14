import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {accountAuthorization, accountAuthorizationReturn} from '../clients/shared/account-authorization.ts'
import {BrowserAccount} from '../clients/app/src/browser-account.ts'
import {AccountSession, type AccountSessionHost} from '../clients/shared/account-session.ts'
import {createHash, randomBytes} from 'node:crypto'

const app = 'https://app.example.test', cloud = 'https://account.example.test'
const query = new URLSearchParams({state: 's'.repeat(43), code_challenge: 'c'.repeat(43), port: '12345'})
test('native return destinations are finite and cannot disclose an authorization code to a nominated URL', () => {
  const original = app + '/connect?' + query, opening = accountAuthorization(original, app)
  assert.equal(accountAuthorizationReturn(opening, 'a'.repeat(32)), 'http://127.0.0.1:12345/account/callback?state=' + 's'.repeat(43) + '&code=' + 'a'.repeat(32))
  for (const value of [original + '&redirect=https://attacker.example', original + '&port=12345', original + '#secret',
    original.replace('12345', '65536'), original.replace('12345', '0'), original.replace('/connect?', '/?'), original.replace(app, 'https://attacker.example')])
    assert.throws(() => accountAuthorization(value, app))
  const mobile = new URLSearchParams(query); mobile.delete('port'); mobile.set('native', 'berry')
  assert.equal(accountAuthorization(app + '/connect?' + mobile, app).callback, 'berry://account/callback')
  assert.throws(() => accountAuthorization(original + '&native=berry', app))
})

test('browser social flow retains its native destination and never stores provider credentials', async t => {
  const writes: unknown[] = [], url = app + '/connect?' + query
  const owner = new BrowserAccount(cloud, app, {read: async () => null, write: async (...value) => {writes.push(value)}}, (async (target, init) => {
    assert.equal(target, cloud + '/api/auth/sign-in/social'); assert.equal(init?.credentials, 'include')
    assert.deepEqual(JSON.parse(String(init?.body)), {provider: 'google', callbackURL: url, errorCallbackURL: url, disableRedirect: true})
    return Response.json({url: 'https://accounts.google.com/o/oauth2/v2/auth?state=controlled'})
  }) as typeof fetch, {url})
  t.after(() => owner.close())
  assert.deepEqual(await owner.act({action: 'social', provider: 'google'}), {url: 'https://accounts.google.com/o/oauth2/v2/auth?state=controlled'})
  assert.deepEqual(writes, [])
})

function nativeFixture() {
  const secrets = new Map<string, string>(), calls: {url: string; headers: Headers; input: unknown}[] = []
  let returnURL: ((value: string) => string) = value => value, opening = '', lostLogout = false
  const host: AccountSessionHost = {
    random: () => randomBytes(32).toString('base64url'), digest: async value => createHash('sha256').update(value).digest('base64url'),
    secret: {read: async key => secrets.get(key) ?? null, write: async (key, value) => {secrets.set(key, value)}, remove: async key => {secrets.delete(key)}},
    authenticate: async (url, callback) => {
      assert.equal(callback, 'berry://account/callback'); opening = url
      const approved = accountAuthorization(url, app)
      return returnURL(accountAuthorizationReturn(approved, 'a'.repeat(32)))
    },
    request: (async (value, init) => {
      const url = String(value), headers = new Headers(init?.headers), input = init?.body ? JSON.parse(String(init.body)) : null
      calls.push({url, headers, input}); assert.equal(init?.redirect, 'error'); assert.equal(init?.credentials, 'omit')
      if (url.endsWith('/providers')) return Response.json({providers: ['google'], applicationOrigin: app})
      if (url.endsWith('/electron/token')) {
        assert.equal(headers.has('authorization'), false); assert.equal(headers.has('cookie'), false); assert.equal(headers.has('origin'), false)
        const start = new URL(opening)
        assert.equal(input.state, start.searchParams.get('state')); assert.equal(await host.digest(input.code_verifier), start.searchParams.get('code_challenge'))
      }
      if (url.endsWith('/sign-out') && lostLogout) throw new Error('Lost logout receipt')
      return Response.json({token: 'unsigned-body', user: {id: 'person', email: 'person@example.test', emailVerified: true}}, {headers: {'set-auth-token': 'signed-human-session'}})
    }) as typeof fetch,
  }
  return {owner: new AccountSession(host), host, secrets, calls, returned: (change: typeof returnURL) => {returnURL = change}, loseLogout: () => {lostLogout = true}}
}

test('native mobile authorization retains only the signed human credential and scopes it to its original server', async () => {
  const f = nativeFixture()
  await f.owner.social(cloud, 'google', new AbortController().signal)
  assert.deepEqual([...f.secrets.values()], ['signed-human-session'])
  await f.owner.request(cloud + '/api/auth/get-session')
  assert.equal(f.calls.at(-1)!.headers.get('authorization'), 'Bearer signed-human-session')
  await f.owner.request('https://another.example.test/api/auth/get-session')
  assert.equal(f.calls.at(-1)!.headers.has('authorization'), false)
  await f.owner.request(cloud + '/api/auth/sign-out', {method: 'POST'})
  assert.equal(f.secrets.size, 0)
})

test('cancelled, intercepted or changed mobile returns never exchange a code', async () => {
  for (const transform of [(value: string) => value.replace('state=', 'state=x'), (value: string) => value.replace('berry:', 'other:'),
    (value: string) => value + '&code=' + 'a'.repeat(32)]) {
    const f = nativeFixture(); f.returned(transform)
    await assert.rejects(f.owner.social(cloud, 'google', new AbortController().signal))
    assert.equal(f.calls.length, 1); assert.equal(f.secrets.size, 0)
  }
  const f = nativeFixture(), stop = new AbortController()
  f.returned(value => {stop.abort(); return value})
  await assert.rejects(f.owner.social(cloud, 'google', stop.signal))
  assert.equal(f.calls.length, 1); assert.equal(f.secrets.size, 0)
})

test('mobile email sign-in shares secure custody; an uncertain sign-out retains its recoverable session', async () => {
  const f = nativeFixture()
  await f.owner.request(cloud + '/api/auth/sign-in/email', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})
  assert.deepEqual([...f.secrets.values()], ['signed-human-session'])
  f.loseLogout()
  await assert.rejects(f.owner.request(cloud + '/api/auth/sign-out', {method: 'POST'}))
  assert.deepEqual([...f.secrets.values()], ['signed-human-session'])
  const restored = new AccountSession(f.host)
  await restored.request(cloud + '/api/auth/get-session')
  assert.equal(f.calls.at(-1)!.headers.get('authorization'), 'Bearer signed-human-session')
})
test('the shared asset server serves the native approval route and keeps unknown paths refused', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-approval-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'index.html'), '<!doctype html><title>Shared Berry application</title>')
  const {serveAssets} = await import(new URL('../clients/desktop/assets.mjs', import.meta.url).href)
  const server = await serveAssets(directory, 0)
  t.after(() => server.close())
  const response = await fetch(server.url + '/connect?state=public-proof')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.match(await response.text(), /Shared Berry application/)
  assert.equal((await fetch(server.url + '/connect/unrecognized')).status, 404)
  // Only content-addressed exports may be retained by the renderer's cache.
  assert.equal(response.headers.get('cache-control'), 'no-store')
  await writeFile(join(directory, 'index-0123456789abcdef0123456789abcdef.js'), 'export {}')
  const bundle = await fetch(server.url + '/index-0123456789abcdef0123456789abcdef.js')
  assert.equal(bundle.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  await bundle.arrayBuffer()
})

