import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, get} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {BerryCloudComponent} from '../components/cloud/component.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import type {Json} from '../machine/memory/value.ts'
import {ComponentManager} from '../machine/components.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {accountLink} from '../clients/shared/account-link.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {profile} from './fixtures/cloud-model.ts'
import type {ModelProfile} from '@berry/cloud-client/gateway'
import {modelBindingVersion} from '../machine/models/resource.ts'

const signal = () => AbortSignal.timeout(10000)
type View = {phase: string; message: string; busy: boolean; browserURL: string | null; enrollmentId: string; revision: string | null; accountId: string | null;
  models: {available: number; applied: number; reopenRequired: boolean}}
type Credential = {id: string; machineId: string; accountId: string; revision: string; expiresAt: string; revokedAt: string | null; sessionBound: boolean}

async function fixture(t: {after(fn: () => Promise<void>): void}) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cloud-component-'))
  const history = new MemoryStore(), machine = await compose(history, [], 1), clock = new SystemClock()
  const store = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(machine.state!, store.storeIdentity)
  secrets.admit('vault', 'Fixture Vault', store)
  const state = {subject: 'fixture-person', accountId: randomUUID(), machineId: '', active: '', expires: false,
    enrollment: null as Credential | null, machineKey: '', drop: '', grants: 0, failLogout: false, failWrite: false,
    login: null as URL | null, proposals: [] as unknown[], errors: [] as unknown[], logouts: 0, usedCodes: new Set<string>(),
    models: [profile] as ModelProfile[], discoveries: 0, discoveryAccount: ''}
  const server = createServer((req, res) => {void (async () => {
    const url = new URL(req.url!, 'http://127.0.0.1'), chunks = await Array.fromAsync(req), input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    const reply = (value: unknown, status = 200) => {res.writeHead(status, {'content-type': 'application/json'}); res.end(JSON.stringify(value))}
    const auth = req.headers.authorization?.slice(7)
    if (url.pathname === '/api/auth/electron/token') {
      assert.equal(input.state, state.login!.searchParams.get('state'))
      assert.equal(createHash('sha256').update(input.code_verifier).digest('base64url'), state.login!.searchParams.get('code_challenge'))
      assert.ok(!state.usedCodes.has(input.token)); state.usedCodes.add(input.token)
      state.active = 'fixture-session-' + randomUUID(); state.expires = false
      res.setHeader('set-auth-token', state.active)
      reply({user: {id: state.subject, email: 'fixture@example.invalid', emailVerified: true}}); return
    }
    if (url.pathname === '/api/auth/sign-out') {
      if (state.failLogout) {res.destroy(); return}
      if (auth === state.active) {state.active = ''; state.logouts++}
      reply({success: true}); return
    }
    if (url.pathname === '/api/device') {reply(auth === state.machineKey && !state.expires && state.active && !state.enrollment?.revokedAt ? state.enrollment : {}, auth === state.machineKey && !state.expires && state.active && !state.enrollment?.revokedAt ? 200 : 401); return}
    if (url.pathname === '/api/device/models') {
      state.discoveries++
      if (auth !== state.machineKey || !state.active || state.expires) {reply({}, 401); return}
      assert.equal(req.headers['x-berry-enrollment-id'], state.enrollment!.id)
      reply({contract: 'berry-cloud-models-v1', enrollmentId: state.enrollment!.id, accountId: state.discoveryAccount || state.accountId,
        observedAt: new Date().toISOString(), models: state.models}); return
    }
    if (url.pathname === '/api/auth/get-session') {reply(auth === state.active && !state.expires ? {user: {id: state.subject, emailVerified: true}} : null); return}
    if (auth !== state.active || state.expires) {reply({}, 401); return}
    if (url.pathname === '/api/account') {
      reply(req.method === 'POST' ? {id: state.accountId} : {account: {id: state.accountId}, quotas: [{unit: 'tokens', available: '100', reserved: '0', charged: '0'}]}); return
    }
    if (url.pathname === '/api/local-machines') {
      if (state.machineId) assert.equal(input.id, state.machineId)
      state.machineId = input.id; reply({id: state.machineId, kind: 'local', accountId: state.accountId}); return
    }
    if (url.pathname === '/api/enrollments' && req.method === 'GET') {reply(state.enrollment ? [state.enrollment] : []); return}
    if (url.pathname === '/api/enrollments' || url.pathname.endsWith('/rotate')) {
      const held = JSON.parse((await store.read('BERRY_CLOUD'))!.value)
      assert.equal(held.pending.secret, input.secret, 'Custody precedes every enrollment mutation')
      assert.equal(held.pending.expiresAt, input.expiresAt)
      assert.equal(held.pending.expectedRevision, input.expectedRevision ?? null)
      state.proposals.push(input)
      const revision = String(BigInt(input.expectedRevision ?? '0') + 1n)
      if (input.secret !== state.machineKey) {
        if (state.enrollment) assert.equal(input.expectedRevision, state.enrollment.revision)
        state.machineKey = input.secret; state.grants++
        state.enrollment = {id: input.id ?? state.enrollment!.id, machineId: state.machineId, accountId: state.accountId,
          revision, expiresAt: input.expiresAt, revokedAt: null, sessionBound: true}
      } else assert.equal(revision, state.enrollment!.revision)
      if (state.drop === 'enroll') {state.drop = ''; res.destroy(); return}
      reply(state.enrollment); return
    }
    reply({}, 404)
  })().catch(error => {state.errors.push(error); res.writeHead(500); res.end('{}')})})
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  const origin = `http://127.0.0.1:${address.port}`
  const manager = new ComponentManager(machine.state!, [BerryCloudComponent.package])
  const record = await manager.select('cloud', 0, {package: 'berry-cloud', revision: '1', enabled: true, configuration: {origin}})
  const custody = secrets.managed(record)
  const host = {clock, environment: {}, access: new ComponentAccess(machine, clock, 'cloud'), credentials: {
    ...custody, async replace(...args: Parameters<typeof custody.replace>) {if (state.failWrite) throw new Error('Controlled custody interruption'); return custody.replace(...args)},
  }}
  let component = new BerryCloudComponent(host, record); await component.start()
  const read = () => component.read(signal()) as Promise<View>
  const send = (input: Json) => component.send(input, signal()) as Promise<View>
  const settle = async () => {
    for (let attempt = 0; attempt < 500; attempt++) {const view = await read(); if (!view.busy) {assert.deepEqual(state.errors, []); return view}; await delay(10)}
    throw new Error('Connection did not settle')
  }
  const login = async () => {
    const view = await send({action: 'begin', store: 'vault', identity: store.storeIdentity, revision: (await store.inspect()).revision})
    assert.equal(view.phase, 'signing-in', view.message); state.login = new URL(view.browserURL!)
    const callback = new URL(`http://127.0.0.1:${state.login.searchParams.get('port')}/account/callback`)
    callback.searchParams.set('state', state.login.searchParams.get('state')!); callback.searchParams.set('code', randomUUID().replaceAll('-', ''))
    await new Promise<void>((resolve, reject) => {get(callback, {headers: {'sec-fetch-mode': 'navigate'}}, response => {response.resume(); response.once('end', resolve)}).once('error', reject)})
    return settle()
  }
  const reopen = async () => {await component.close(); component = new BerryCloudComponent(host, record); await component.start(); return read()}
  t.after(async () => {await component.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); store.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  return {read, send, login, reopen, state, store, secrets, history, host, record, machine, channel: () => component}
}

test('the Cloud view is admitted through the real machine HTTP host and exposes only local observations', async t => {
  const f = await fixture(t), token = 'controlled-host-access-' + randomUUID()
  const host = new Host(f.machine, {token, limits: {calls: 1, steps: 4, concurrency: 1, timeout: 10000}}, new SystemClock(), [f.channel()])
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token}, fetch, 'poll')
  const before = await api.resource(f.channel().name, signal()) as View
  assert.equal(before.phase, 'signed-out')
  assert.equal(f.state.grants, 0)
  assert.equal(before.enrollmentId, (await f.read()).enrollmentId)
})

test('lost issue and rotation acknowledgements replay exact retained proposals after reopening without duplicate grants', async t => {
  const f = await fixture(t)
  f.state.drop = 'enroll'
  assert.equal((await f.login()).phase, 'pending')
  assert.equal(f.state.grants, 1)
  const first = await f.read(), secret = f.state.machineKey
  assert.equal((await f.reopen()).enrollmentId, first.enrollmentId)
  assert.equal((await f.send({action: 'resume'})).phase, 'connected')
  assert.equal(f.state.grants, 1)
  assert.deepEqual(f.state.proposals[0], f.state.proposals[1])
  f.state.drop = 'enroll'
  assert.equal((await f.send({action: 'rotate'})).phase, 'pending')
  await f.reopen()
  const rotated = await f.send({action: 'resume'})
  assert.equal(rotated.phase, 'connected'); assert.equal(rotated.revision, '2'); assert.equal(f.state.grants, 2)
  assert.deepEqual(f.state.proposals[2], f.state.proposals[3]); assert.notEqual(secret, f.state.machineKey)
  const exposed = JSON.stringify([await f.read(), await f.secrets.snapshot(), await Array.fromAsync(f.history.read())])
  for (const value of [f.state.active, f.state.machineKey, secret]) {
    assert.ok(!exposed.includes(value)); assert.ok(!(await readFile(join(f.store.directory, 'vault'), 'utf8')).includes(value))
  }
})

test('disconnect survives unknown logout, releases session before local custody, and reconnects the same enrollment', async t => {
  const f = await fixture(t), initial = await f.login()
  assert.equal(initial.phase, 'connected')
  f.state.failLogout = true
  assert.equal((await f.send({action: 'disconnect'})).phase, 'disconnecting')
  assert.ok(JSON.parse((await f.store.read('BERRY_CLOUD'))!.value).session)
  await f.reopen(); f.state.failLogout = false
  assert.equal((await f.send({action: 'resume'})).phase, 'signed-out')
  assert.equal(f.state.logouts, 1)
  assert.equal(JSON.parse((await f.store.read('BERRY_CLOUD'))!.value).session, null)
  const next = await f.login()
  assert.equal(next.phase, 'connected'); assert.equal(next.enrollmentId, initial.enrollmentId); assert.equal(next.revision, '2')
})

test('revoked custody refuses remote mutation and a missing local key does not claim remote logout', async t => {
  const f = await fixture(t), initial = await f.login()
  const stored = (await f.store.read('BERRY_CLOUD'))!
  await f.secrets.change('BERRY_CLOUD', (await f.store.inspect()).revision, {value: stored.value, hint: stored.hint, uses: ['process']})
  assert.equal((await f.send({action: 'rotate'})).phase, 'unavailable')
  assert.equal(f.state.grants, 1)
  await f.secrets.change('BERRY_CLOUD', (await f.store.inspect()).revision, null)
  assert.match((await f.read()).message, /Remote sessions may remain/)
  assert.equal(f.state.logouts, 0)
  const next = await f.login()
  assert.equal(next.phase, 'connected'); assert.equal(next.enrollmentId, initial.enrollmentId); assert.equal(f.state.grants, 2)
})

test('expired authorization can be restored, another account is refused, and an origin change cannot redirect custody', async t => {
  const f = await fixture(t), initial = await f.login()
  f.state.expires = true
  assert.equal((await f.send({action: 'refresh'})).phase, 'expired')
  f.state.subject = 'another-person'
  assert.match((await f.login()).message, /already linked/)
  assert.equal(f.state.grants, 1); assert.equal(f.state.logouts, 1)
  f.state.subject = 'fixture-person'
  assert.equal((await f.login()).phase, 'connected')
  assert.equal((await f.read()).enrollmentId, initial.enrollmentId)
  const changed = new BerryCloudComponent(f.host, {...f.record, selection: {...f.record.selection!, configuration: {origin: 'https://example.invalid'}}})
  t.after(() => changed.close())
  await assert.rejects(changed.start(), /original account origin/)
})

test('failed durable proposal storage refuses dispatch without forgetting the working key', async t => {
  const f = await fixture(t); await f.login(); f.state.failWrite = true
  assert.equal((await f.send({action: 'rotate'})).phase, 'pending')
  assert.equal(f.state.grants, 1)
  f.state.failWrite = false
  assert.equal((await f.send({action: 'resume'})).phase, 'connected')
  assert.equal(f.state.grants, 1)
})

test('browser destinations allow only account pages and exact public PKCE parameters', () => {
  const login = 'https://accounts.example/connect?port=14500&state=' + 'a'.repeat(43) + '&code_challenge=' + 'b'.repeat(43)
  assert.equal(accountLink(login), login)
  assert.equal(accountLink('https://accounts.example/billing'), 'https://accounts.example/billing')
  for (const value of [login + '&token=secret', login + '#fragment', login.replace('14500', '65536'), 'file:///billing', 'berry://billing',
    'https://user:password@accounts.example/billing', 'https://accounts.example/elsewhere', 'http://accounts.example/billing']) assert.throws(() => accountLink(value))
})

test('model discovery is explicit, scoped and retained across reopening without replacing accepted resources', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.channel().describe().models, [])
  await f.login()
  assert.equal(f.state.discoveries, 0)
  const saved = await f.send({action: 'models'})
  assert.equal(saved.models.available, 1); assert.equal(saved.models.applied, 0); assert.equal(saved.models.reopenRequired, true)
  assert.deepEqual(f.channel().describe().models, [], 'Refresh cannot mutate the current host inventory')
  await f.reopen()
  assert.equal(f.state.discoveries, 1, 'Opening and reading a machine must work without discovery IO')
  const first = f.channel().describe().models[0]!
  assert.equal(first.pricing, null); assert.equal(first.provider, 'cloud')
  const send: typeof fetch = async () => {throw new Error('Construction and authorization perform no provider HTTP')}
  const resource = f.channel().connect(first, undefined, send, f.host.clock)
  await resource.authorize()
  const binding = modelBindingVersion(resource)
  await f.send({action: 'rotate'})
  assert.equal(modelBindingVersion(f.channel().connect(first, undefined, send, f.host.clock)), binding)
  await resource.authorize()
  f.state.models = []
  await f.send({action: 'models'}); await f.reopen()
  const archived = f.channel().connect(f.channel().describe().models[0]!, undefined, send, f.host.clock)
  assert.equal(modelBindingVersion(archived), binding)
  assert.match(archived.unavailable!, /retained for recovery/)
  await archived.authorize()
  f.state.discoveryAccount = randomUUID()
  const refused = await f.send({action: 'models'})
  assert.match(refused.message, /different account/)
  assert.equal(refused.models.available, 0)
  await f.send({action: 'disconnect'})
  await assert.rejects(archived.authorize(), /original Cloud account connection/)
  const retained = JSON.stringify(await Array.fromAsync(f.history.read()))
  assert.ok(retained.includes(profile.revision))
  assert.ok(!retained.includes(f.state.machineKey))
})

test('changed discovery bytes cannot overwrite a saved profile and pending rotation denies model credentials', async t => {
  const f = await fixture(t)
  await f.login(); await f.send({action: 'models'}); await f.reopen()
  const first = f.channel().describe().models[0]!
  const resource = f.channel().connect(first, undefined, fetch, f.host.clock)
  f.state.models = [{...profile, model: 'replacement/model'}]
  const refused = await f.send({action: 'models'})
  assert.match(refused.message, /revision changed/)
  await f.reopen()
  assert.deepEqual(f.channel().describe().models[0], first)
  f.state.drop = 'enroll'
  await f.send({action: 'rotate'})
  const current = f.channel().connect(first, undefined, fetch, f.host.clock)
  await assert.rejects(current.authorize(), /original Cloud account connection/)
  assert.equal(await current.recover(current.prepare({instructions: 'Reply', tools: [], turns: []}, first.defaults), {id: 'machine/call/1/0', signal: signal()}), undefined)
  await f.send({action: 'resume'})
  await current.authorize()
  await assert.rejects(resource.authorize(), /abort/i, 'Closed owners cannot retain credential access')
})
