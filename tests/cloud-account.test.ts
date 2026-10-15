import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer, get} from 'node:http'
import {createHash, randomUUID} from 'node:crypto'
import {mkdtemp, readFile, writeFile, mkdir, rm} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {CloudAccount, openCloudAccount, retainCloudAccount} from '../composition/cloud-account.ts'
import {ComponentManager} from '../machine/components.ts'
import {HostComponents} from '../composition/components.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {Secrets} from '../machine/secrets.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {readAccount} from '../server/account.ts'
import {profile} from './fixtures/cloud-model.ts'
import type {ModelProfile} from '@berry/cloud-client/gateway'
import {modelBindingVersion} from '../machine/models/resource.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {CloudClassification} from '../adapters/models/cloud-classification.ts'
import {CloudGeneration} from '../adapters/models/cloud.ts'
import {CloudMedia} from '../adapters/models/cloud-media.ts'
import {CloudGeminiLiveResource} from '../components/gemini-live/cloud.ts'
import {classificationProfile, classificationInput} from './fixtures/cloud-classification.ts'
import {hostedDeclaration} from '../composition/hosted-assembly.ts'
import {buildAssembly} from '../composition/assembly.ts'

test('Cloud discovery admits classification through the existing model provider and preserves it for recovery', async t => {
  const f = await fixture(t)
  f.state.models = [profile, classificationProfile]
  await f.login(); await f.send({action: 'models'}); await f.reopen()
  const descriptor = f.channel().describe().models.find(model => model.operation === 'classification')!
  assert.equal(descriptor.interaction, 'request'); assert.deepEqual(descriptor.output_modalities, ['decisions'])
  const model = f.channel().connect(descriptor, undefined, fetch, f.host.clock)
  assert.ok(model instanceof CloudClassification)
  const prepared = model.prepare(classificationInput, {})
  await model.authorize()
  f.state.models = [profile]; await f.send({action: 'models'}); await f.reopen()
  const archivedDescriptor = f.channel().describe().models.find(model => model.operation === 'classification')!
  const archived = f.channel().connect(archivedDescriptor, undefined, fetch, f.host.clock)
  assert.ok(archived instanceof CloudClassification)
  assert.equal(archived.identity, model.identity)
  assert.ok(prepared); assert.match(archived.unavailable!, /retained for recovery/)
})

test('Cloud media profiles hold one stable connection per operation and are never a text preference', async t => {
  const f = await fixture(t)
  const media = (operation: 'image-generation' | 'video-generation', fill: string, model: string): ModelProfile => ({profile: 'berry-cloud-media-v1',
    revision: 'sha256:' + fill.repeat(64), service: operation === 'image-generation' ? 'application-images' : 'application-video', model,
    meter: 'sha256:' + 'e'.repeat(64), operation, settings: {type: 'object', properties: {aspect_ratio: {enum: ['1:1', '16:9']}}},
    defaults: {aspect_ratio: '1:1'}, expiresAt: '2099-01-01T00:00:00.000Z'})
  f.state.models = [profile, media('image-generation', '1', 'fixture/image'), media('image-generation', '2', 'fixture/image-later'),
    media('video-generation', '3', 'fixture/video')]
  await f.login(); await f.send({action: 'models'}); await f.reopen()
  const inventory = f.channel().describe(), described = inventory.models.filter(model => model.operation.endsWith('-generation'))
  assert.deepEqual(described.map(model => [model.connection.replace(/^.*-(image|video)$/, '$1'), model.id]), [['image', 'fixture/image'], ['video', 'fixture/video']])
  assert.ok(described.every(model => !inventory.preference.includes(model.connection)), 'Media never becomes a text model preference')
  const image = f.channel().connect(described[0]!, undefined, fetch, f.host.clock)
  assert.ok(image instanceof CloudMedia); assert.equal(image.definition.name, described[0]!.connection)
  assert.throws(() => image.prepare({prompt: 'x', settings: {aspect_ratio: '4:5'}}, described[0]!.defaults))
})

test('Cloud model selection requires the reviewed profile and permission versions and preserves existing authority', async t => {
  const f = await fixture(t)
  f.state.models = [{...profile, profile: 'berry-cloud-responses-stream-v1'}]
  await f.login()
  const observe = () => f.channel().read(signal()) as Promise<{models: {review: string; selectionRequired: boolean; reopenRequired: boolean}}>
  const view = await observe(), before = await f.host.permissions.read()
  assert.ok('review' in view.models && 'selectionRequired' in view.models)
  assert.deepEqual(before.permissions, ['existing-local-capability'], 'Discovery grants nothing')
  assert.equal(view.models.selectionRequired, true)
  await f.host.permissions.select(before.version, [...before.permissions, 'independent-capability'])
  await assert.rejects(f.send({action: 'apply-models', review: view.models.review!}), /models or machine permissions changed/)
  assert.equal((await f.host.permissions.read()).permissions.length, 2)
  const reviewed = await observe()
  assert.ok('review' in reviewed.models)
  const applied = await f.channel().send({action: 'apply-models', review: reviewed.models.review!}, signal())
  assert.deepEqual(applied, {applied: reviewed.models.review})
  assert.deepEqual((await f.host.permissions.read()).permissions, ['existing-local-capability', 'independent-capability', `cloud-${profile.revision.slice(7)}`])
  await f.reopen()
  const descriptor = f.channel().describe().models[0]!
  assert.equal(descriptor.interaction, 'stream'); assert.deepEqual(descriptor.input_modalities, ['text', 'image'])
  const read = await observe()
  assert.ok('review' in read.models)
  assert.equal(read.models.reopenRequired, false)
  f.state.models = []
  await f.send({action: 'models'})
  await assert.rejects(f.send({action: 'apply-models', review: read.models.review!}), /models or machine permissions changed/)
  assert.equal((await f.host.permissions.read()).permissions.length, 3, 'Removal cannot rewrite earlier grants')
})
import {HostingPeer} from './fixtures/hosting.ts'
import {MailDirectoryPeer} from './fixtures/mail-directory.ts'
import type {Account} from '../clients/app/src/account.ts'

test('mail delivery observation is read-only, bounded and tied to the selected mailbox', async t => {
  const f = await fixture(t); await f.login(); await f.send({action: 'mail-default'})
  const box = f.mail.boxes[0]!
  const result = await f.send({action: 'mail-activity', id: box.id})
  assert.equal(result.mail!.data!.activity!.mailboxId, box.id)
  assert.deepEqual(result.mail!.data!.activity!.outgoing, [])
  assert.equal(result.mail!.pending, null)
  assert.equal(f.mail.requests.at(-1)!.method, 'GET')
  f.mail.activity = {mailboxId: randomUUID(), incoming: [], outgoing: [], limit: 50, meaning: 'Wrong scope'}
  const wrong = await f.send({action: 'mail-activity', id: box.id})
  assert.equal(wrong.feedback, 'error'); assert.equal(wrong.mail!.data!.activity!.mailboxId, box.id)
  assert.equal(wrong.mail!.pending, null)
})

const signal = () => AbortSignal.timeout(10000)
type View = {phase: string; message: string; feedback: string; busy: boolean; access: {until: number} | null; verifying?: true; profile: {name: string; email: string} | null; enrollmentId: string; revision: string | null; accountId: string | null;
  models: {available: number; applied: number; reopenRequired: boolean}; mail: Account['mail']; hosting: Account['hosting']}
type Credential = {id: string; machineId: string; accountId: string; revision: string; expiresAt: string; revokedAt: string | null; sessionBound: boolean}

async function fixture(t: {after(fn: () => Promise<void>): void}, hosted = false) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-cloud-component-'))
  const history = new MemoryStore(), machine = await compose(history, [], 1), clock = new SystemClock()
  const store = new SecretVault('vault', join(directory, 'vault')), secrets = new Secrets(machine.state!, store.storeIdentity)
  secrets.admit('vault', 'Fixture Vault', store)
  const state = {subject: 'fixture-person', accountId: randomUUID(), machineId: hosted ? randomUUID() : '', active: '', expires: false,
    requests: [] as {path: string; method: string}[],
    enrollment: null as Credential | null, machineKey: '', drop: '', grants: 0, failLogout: false, failWrite: false,
    login: null as URL | null, proposals: [] as unknown[], errors: [] as unknown[], logouts: 0, usedCodes: new Set<string>(),
    models: [profile] as ModelProfile[], discoveries: 0, discoveryAccount: '', profileName: 'Fixture person', forms: [] as unknown[], purchases: [] as {id: string; priceId: string}[],
    sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(), sessionChecks: 0, unavailable: '',
    proof: undefined as {state: string; challenge: string} | undefined, exchanges: 0, externalCustody: '',
    signin: undefined as (() => Promise<void>) | undefined,
    request: undefined as ((path: string) => Promise<void>) | undefined,
    logout: undefined as (() => Promise<void>) | undefined}
  const mail = new MailDirectoryPeer(state.accountId), hosting = new HostingPeer(state.accountId)
  if (hosted) {
    hosting.active = true
    hosting.handle(new URL('https://fixture.invalid/api/hosted-machines'), 'POST', {id: state.machineId, profileRevision: hosting.profile!.revision})
  }
  const server = createServer((req, res) => {void (async () => {
    const url = new URL(req.url!, 'http://' + req.headers.host), chunks = await Array.fromAsync(req), input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    state.requests.push({path: url.pathname, method: req.method!})
    await state.request?.(url.pathname)
    const reply = (value: unknown, status = 200) => {res.writeHead(status, {'content-type': 'application/json'}); res.end(JSON.stringify(value))}
    const auth = req.headers.authorization?.slice(7)
    if (url.pathname === '/api/auth/get-session') state.sessionChecks++
    if (url.pathname === state.unavailable) {reply({}, 503); return}
    if (url.pathname === '/api/auth/providers') {reply({providers: ['google'], applicationOrigin: 'https://app.example.test'}); return}
    if (['/api/auth/sign-up/email', '/api/auth/send-verification-email', '/api/auth/request-password-reset'].includes(url.pathname)) {
      state.forms.push(input); reply({success: true}); return
    }
    if (url.pathname === '/api/auth/electron/token') {
      state.exchanges++
      assert.equal(auth, undefined); assert.equal(req.headers.cookie, undefined)
      assert.equal(input.state, state.proof?.state)
      assert.equal(createHash('sha256').update(input.code_verifier).digest('base64url'), state.proof?.challenge)
      if (state.usedCodes.has(input.token)) {reply({}, 404); return}
      state.usedCodes.add(input.token)
      state.active = 'fixture-session-' + randomUUID(); state.expires = false
      if (state.drop === 'exchange') {state.drop = ''; res.destroy(); return}
      res.setHeader('set-auth-token', state.active)
      reply({token: 'unsigned-body-token', user: {id: state.subject, email: 'fixture@example.invalid', emailVerified: true}}); return
    }
    if (url.pathname === '/api/auth/sign-in/email') {
      await state.signin?.()
      assert.equal(input.email, 'fixture@example.invalid')
      if (input.password !== 'controlled-password') {reply({code: 'INVALID_EMAIL_OR_PASSWORD'}, 401); return}
      state.active = 'fixture-session-' + randomUUID(); state.expires = false
      res.setHeader('set-auth-token', state.active)
      reply({token: 'unsigned-body-token', user: {id: state.subject, email: 'fixture@example.invalid', emailVerified: true}}); return
    }
    if (url.pathname === '/api/auth/sign-out') {
      await state.logout?.()
      if (state.failLogout) {res.destroy(); return}
      if (auth === state.active) {state.active = ''; state.logouts++}
      reply({success: true}); return
    }
    if (url.pathname === '/api/device') {reply(auth === state.machineKey && !state.expires && state.active && !state.enrollment?.revokedAt ? state.enrollment : {}, auth === state.machineKey && !state.expires && state.active && !state.enrollment?.revokedAt ? 200 : 401); return}
    if (url.pathname === '/api/device/mailboxes') {
      if (auth !== state.machineKey || !state.active || state.expires) {reply({}, 401); return}
      reply({contract: 'berry-cloud-mail-v1', enrollmentId: state.enrollment!.id, accountId: state.accountId,
        delivery: 'not-connected', mailboxes: [], profiles: []}); return
    }
    if (url.pathname === '/api/device/models') {
      state.discoveries++
      if (auth !== state.machineKey || !state.active || state.expires) {reply({}, 401); return}
      assert.equal(req.headers['x-berry-enrollment-id'], state.enrollment!.id)
      reply({contract: 'berry-cloud-models-v1', enrollmentId: state.enrollment!.id, accountId: state.discoveryAccount || state.accountId,
        observedAt: new Date().toISOString(), models: state.models}); return
    }
    if (url.pathname === '/api/auth/get-session') {reply(auth === state.active && !state.expires
      ? {session: {expiresAt: state.sessionExpiresAt}, user: {id: state.subject, name: state.profileName, emailVerified: true}} : null); return}
    if (auth !== state.active || state.expires) {reply({}, 401); return}
    if (hosting.active && (['/api/hosting', '/api/machines'].includes(url.pathname) || url.pathname.startsWith('/api/hosted-machines'))) {
      if (req.method !== 'GET' && !url.pathname.endsWith('/access')) {
        const saved = await host.state.get('account', 'hosting-request')
        assert.ok(saved.value && typeof saved.value === 'object' && 'input' in saved.value, 'Machine intent precedes dispatch')
      }
      const result = hosting.handle(url, req.method!, input)
      if ('drop' in result && result.drop) {res.destroy(); return}
      reply(result.body, result.status); return
    }
    if (url.pathname.startsWith('/api/mailboxes') || url.pathname === '/api/machines') {
      if (req.method !== 'GET') {
        const saved = await host.state.get('account', 'mail-request')
        assert.ok(saved.value && typeof saved.value === 'object' && 'input' in saved.value, 'Mail intent precedes dispatch')
      }
      const result = mail.handle(url.pathname, req.method!, input)
      if (result.drop) {res.destroy(); return}
      reply(result.body, result.status); return
    }
    if (url.pathname === '/api/catalog') {reply({offers: [], meters: {}, checkout: [], next: null}); return}
    if (url.pathname === '/api/billing') {reply({purchases: [], mode: 'test', portal: false}); return}
    if (url.pathname === '/api/account/export') {reply({contract: 'berry-account-export-v1', accountId: state.accountId,
      section: url.searchParams.get('section'), items: [], next: null}); return}
    if (url.pathname === '/api/account/closure') {reply({closure: req.method === 'DELETE' ? null : {id: input.id}}); return}
    if (url.pathname === '/api/billing/changes') {
      if (state.drop === 'subscription') {state.drop = ''; res.destroy(); return}
      reply({phase: 'prepared'}); return
    }
    if (url.pathname === '/api/billing/refresh') {reply({scheduled: true}); return}
    if (url.pathname === '/api/auth/update-user') {state.profileName = input.name; reply({status: true}); return}
    if (url.pathname === '/api/billing/checkouts') {
      const saved = await machine.state!.get('component:' + address(['cloud', 'account']).slice(7), 'purchase')
      assert.deepEqual(saved.value, {id: input.id, priceId: input.priceId}, 'Purchase intent precedes dispatch')
      assert.equal(input.presentation, 'embedded_page')
      if (!state.purchases.some(item => item.id === input.id)) state.purchases.push(input)
      if (state.drop === 'purchase') {state.drop = ''; res.destroy(); return}
      reply({id: input.id, phase: 'prepared'}); return
    }
    if (url.pathname === '/api/account') {
      reply(req.method === 'POST' ? {id: state.accountId} : {account: {id: state.accountId}, quotas: [{unit: 'tokens', available: '100', reserved: '0', charged: '0'}]}); return
    }
    if (url.pathname === '/api/local-machines') {
      if (state.machineId) assert.equal(input.id, state.machineId)
      state.machineId = input.id; reply({id: state.machineId, kind: 'local', accountId: state.accountId}); return
    }
    if (url.pathname === '/api/enrollments' && req.method === 'GET') {reply(state.enrollment ? [state.enrollment] : []); return}
    if (/^\/api\/enrollments\/[^/]+$/.test(url.pathname) && req.method === 'GET') {
      reply(state.enrollment?.id === url.pathname.split('/').at(-1) ? state.enrollment : {}, state.enrollment?.id === url.pathname.split('/').at(-1) ? 200 : 404); return
    }
    if (url.pathname === '/api/enrollments' || url.pathname.endsWith('/rotate')) {
      const custody = state.externalCustody ? new SecretVault('vault', state.externalCustody) : store
      let held
      try {held = JSON.parse((await custody.read('BERRY_CLOUD'))!.value)} finally {if (custody !== store) custody.close()}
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
  const listener = server.address(); assert.ok(listener && typeof listener !== 'string')
  const origin = `http://127.0.0.1:${listener.port}`
  const record = {id: 'cloud', origin, secret: 'BERRY_CLOUD', ...(hosted ? {hosted: {
    contract: 'berry-hosted-account-v1' as const, origin, accountId: state.accountId, machineId: state.machineId}} : {})}
  const custody = secrets.manage('Cloud fixture', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])
  const permissions = new MachinePermissions(machine.state!)
  await permissions.initialize(['existing-local-capability'])
  const host = {clock, machineId: machine.id, content: new ComponentAccess(machine, clock, 'cloud').content, permissions, namespace: 'component:' + address(['cloud', 'account']).slice(7), state: new ComponentAccess(machine, clock, 'cloud').state, stores: () => secrets.snapshot(), credentials: {
    ...custody, async replace(...args: Parameters<typeof custody.replace>) {if (state.failWrite) throw new Error('Controlled custody interruption'); return custody.replace(...args)},
  }}
  let component = new CloudAccount(host, record); await component.start()
  const read = async () => {
    const value = JSON.parse(JSON.stringify(await component.read(signal())))
    readAccount(value)
    return value as View
  }
  const send = (input: Json) => component.send(input, signal()) as Promise<View>
  const login = () => send({action: 'signin', email: 'fixture@example.invalid', password: 'controlled-password'})
  const reopen = async () => {await component.close(); component = new CloudAccount(host, record); await component.start(); return read()}
  // A saved sign-in is confirmed in the background; observe its settled view.
  const verified = async () => {
    for (let attempt = 0; attempt < 500; attempt++) {const value = await read(); if (!value.verifying) return value; await delay(10)}
    throw new Error('Saved session verification did not settle')
  }
  t.after(async () => {await component.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); store.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  return {read, send, login, reopen, verified, state, mail, hosting, store, secrets, history, host, record, machine, channel: () => component}
}

test('desktop browser sign-in retains its proof on the machine and opens the original account through ordinary custody', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.channel().send({action: 'providers'}, signal()), {providers: ['google'], applicationOrigin: 'https://app.example.test'})
  const opening = await f.channel().send({action: 'social', provider: 'google'}, signal()) as {url: string}
  const url = new URL(opening.url)
  assert.equal(url.origin, 'https://app.example.test'); assert.equal(url.pathname, '/connect')
  assert.equal(url.searchParams.get('provider'), 'google'); assert.equal(url.searchParams.has('code_verifier'), false)
  f.state.proof = {state: url.searchParams.get('state')!, challenge: url.searchParams.get('code_challenge')!}
  const callback = `http://127.0.0.1:${url.searchParams.get('port')}/account/callback?state=${f.state.proof.state}&code=${'a'.repeat(32)}`
  const returned = await new Promise<number | undefined>((resolve, reject) => {
    const request = get(callback, {headers: {'sec-fetch-mode': 'navigate'}}, response => {response.resume(); resolve(response.statusCode)})
    request.on('error', reject)
  })
  assert.equal(returned, 200)
  const until = Date.now() + 5000
  while ((await f.read()).phase !== 'connected' && Date.now() < until) await delay(20)
  assert.equal((await f.read()).phase, 'connected'); assert.equal(f.state.exchanges, 1)
  assert.equal((await f.reopen()).phase, 'saved')
  await f.send({action: 'refresh'}); assert.equal((await f.read()).accountId, f.state.accountId)
  assert.equal(JSON.stringify(await f.read()).includes(f.state.active), false)
})

test('signing out while the provider browser is open retires only that pending login', async t => {
  const f = await fixture(t)
  const result = await f.channel().send({action: 'social', provider: 'google'}, signal()) as {url: string}, url = new URL(result.url)
  await f.send({action: 'disconnect'})
  await assert.rejects(fetch(`http://127.0.0.1:${url.searchParams.get('port')}/account/callback?state=${url.searchParams.get('state')}&code=${'a'.repeat(32)}`))
  assert.equal(f.state.exchanges, 0); assert.equal(await f.store.read('BERRY_CLOUD'), null)
  assert.equal((await f.read()).phase, 'signed-out')
})

test('hosted entry retains the machine proof privately and exchanges one code into ordinary custody', async t => {
  const f = await fixture(t, true)
  const prepared = await f.channel().send({action: 'prepare-signin'}, signal()) as Record<string, string>
  assert.equal(prepared.status, 'prepared'); assert.equal(prepared.machineId, f.state.machineId)
  assert.equal(prepared.accountId, f.state.accountId); assert.equal(prepared.origin, f.record.origin)
  assert.match(prepared.challenge!, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(prepared.verifier, undefined); assert.equal(await f.store.read('BERRY_CLOUD'), null)
  const observation = JSON.stringify(await f.read())
  assert.ok(!observation.includes(prepared.state!)); assert.ok(!observation.includes(prepared.challenge!))
  f.state.proof = {state: prepared.state!, challenge: prepared.challenge!}
  await assert.rejects(f.send({action: 'complete-signin', state: 'wrong', code: 'a'.repeat(32)}), /fresh application/)
  assert.equal(f.state.exchanges, 0)
  const complete = await f.send({action: 'complete-signin', state: prepared.state!, code: 'a'.repeat(32)})
  assert.ok(complete.access); assert.equal(complete.phase, 'connected')
  assert.equal(f.state.enrollment?.machineId, f.record.hosted!.machineId)
  assert.ok((await f.store.read('BERRY_CLOUD'))!.value.includes(f.state.active))
  assert.ok(!JSON.stringify(complete).includes(f.state.active))
  await assert.rejects(f.send({action: 'complete-signin', state: prepared.state!, code: 'a'.repeat(32)}), /fresh application/)
  assert.equal(f.state.exchanges, 1)
  const ready = await f.channel().send({action: 'prepare-signin'}, signal()) as Record<string, string>
  assert.equal(ready.status, 'ready'); assert.equal(ready.subject, f.state.subject)
  assert.equal(ready.challenge, undefined); assert.equal(f.state.exchanges, 1)
  const local = await fixture(t)
  await assert.rejects(local.send({action: 'prepare-signin'}), /original host account projection/)
  assert.equal(local.state.requests.length, 0)
})

test('hosted sign-in loss, replacement and restart cannot repeat an uncertain exchange', async t => {
  const f = await fixture(t, true)
  await assert.rejects(f.send({action: 'prepare-signin', challenge: 'attacker'}), /no supplied proof/)
  const prepare = async () => {
    const v = await f.channel().send({action: 'prepare-signin'}, signal()) as Record<string, string>
    f.state.proof = {state: v.state!, challenge: v.challenge!}
    return {action: 'complete-signin', state: v.state!, code: 'b'.repeat(32)}
  }
  const old = await prepare(), current = await prepare()
  await assert.rejects(f.send(old), /fresh application/)
  f.state.drop = 'exchange'
  await assert.rejects(f.send(current))
  assert.equal(f.state.exchanges, 1); assert.equal(await f.store.read('BERRY_CLOUD'), null)
  await assert.rejects(f.send(current), /fresh application/)
  const beforeRestart = await prepare()
  await f.reopen()
  await assert.rejects(f.send(beforeRestart), /fresh application/)
  assert.equal(f.state.exchanges, 1); assert.deepEqual(f.state.errors, [])
})

test('the ordinary hosted process makes every shipped agent available after sign-in and restart', {timeout: 90000}, async t => {
  const f = await fixture(t, true), root = await mkdtemp(join(tmpdir(), 'berry-hosted-entry-'))
  const state = join(root, 'machine.sqlite'), workspace = join(root, 'workspace'), bundle = join(root, 'hosted.bundle')
  const models: ModelProfile[] = [
    {...profile, profile: 'berry-cloud-chat-request-v1', outputTokens: 131072, contextTokens: 500000, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'], revision: 'sha256:' + 'a'.repeat(64)},
    {...profile, profile: 'berry-cloud-chat-stream-v1', outputTokens: 131072, contextTokens: 500000, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'], revision: 'sha256:' + 'b'.repeat(64)}, classificationProfile]
  // Production keeps older profiles for existing work. Their presence must not
  // block the three granted defaults or silently enlarge machine permissions.
  const extra = {...profile, revision: 'sha256:' + 'e'.repeat(64)}
  f.state.models = [...models, extra]; f.state.externalCustody = state + '.secrets'
  await mkdir(workspace)
  await writeFile(join(root, 'hosted.yaml'), hostedDeclaration(await readFile(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'), models))
  await writeFile(bundle, await buildAssembly(join(root, 'hosted.yaml')))
  await writeFile(join(root, 'account.json'), JSON.stringify(f.record.hosted))
  const token = 'isolated-hosted-administration-' + randomUUID()
  const children: {close(): Promise<void>}[] = []
  t.after(async () => {for (const child of children.reverse()) await child.close(); await rm(root, {recursive: true, force: true})})
  const launch = () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../composition/serve.ts', import.meta.url)), state, '--bundle', bundle], {cwd: workspace,
      env: {PATH: process.env.PATH, HOME: root, USERPROFILE: root, TEMP: root, TMP: root,
        ...Object.fromEntries(['SystemRoot', 'PATHEXT'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : [])),
        BERRY_SERVER_TOKEN: token, BERRY_SERVER_PORT: '0', BERRY_HOSTED_ACCOUNT: join(root, 'account.json')},
      stdio: ['ignore', 'pipe', 'pipe']})
    let output = '', errors = ''
    child.stdout.on('data', b => {output += b}); child.stderr.on('data', b => {errors += b})
    const exit = once(child, 'exit')
    const opened = async (count: number) => {
      const until = Date.now() + 40000
      while (Date.now() < until) {
        // Readable and fully initialized are separate lifecycle observations.
        // Count completed openings so post-sign-in checks cannot select the
        // initial listener that the original process is about to retire.
        const lines = output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
          .filter(value => value.phase === 'running')
        if (lines.length >= count) return lines[count - 1] as {url: string; machineId: string; executionId?: string}
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('Hosted process exited: ' + errors)
        await delay(20)
      }
      throw new Error('Hosted opening timed out: ' + errors)
    }
    const running = {opened, async close() {if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exit}}
    children.push(running); return running
  }
  const first = launch()
  const initial = await first.opened(1), api = new Api({url: initial.url, token}, fetch)
  assert.equal(initial.executionId, undefined)
  const prepared = await api.resource('account', signal(), {action: 'prepare-signin'}) as Record<string, string>
  f.state.proof = {state: prepared.state!, challenge: prepared.challenge!}
  // A host may close its startup transport after retaining sign-in. Observe the
  // original process opening; never repeat the accepted code on response loss.
  await api.resource('account', signal(), {action: 'complete-signin', state: prepared.state!, code: 'c'.repeat(32)}).catch(() => {})
  const ready = await first.opened(2), opened = new Api({url: ready.url, token}, fetch)
  assert.equal(ready.machineId, initial.machineId)
  const info = await opened.info(signal())
  assert.deepEqual(info.pending, [], 'Every shipped agent must prepare with the advertised Cloud model capabilities')
  assert.deepEqual(info.agents.map(agent => agent.title).sort(), ['Agent Builder', 'Assistant'])
  assert.ok(info.agents.every(agent => agent.available))
  assert.ok(ready.executionId, 'The shared Assistant must supply editable Home: ' + JSON.stringify(info))
  assert.equal(info.machineId, initial.machineId); assert.equal(f.state.exchanges, 1); assert.equal(f.state.grants, 1)
  let connected = readAccount(await opened.resource('account', signal()))
  // The saved sign-in is confirmed in the background after restart.
  for (let attempt = 0; connected.verifying && attempt < 500; attempt++) {await delay(10); connected = readAccount(await opened.resource('account', signal()))}
  assert.ok(connected.access); assert.equal(connected.models?.applied, 4)
  const authority = await opened.resource('components', signal()) as {permissions: {selected: {permissions: string[]}}}
  assert.ok(!authority.permissions.selected.permissions.includes('berry-cloud-' + extra.revision.slice(7)))
  const retained = ready.executionId
  await first.close()
  const second = launch()
  const restored = await second.opened(1)
  assert.equal(restored.machineId, initial.machineId); assert.equal(restored.executionId, retained)
  assert.equal(f.state.exchanges, 1); assert.equal(f.state.grants, 1)
  assert.ok(!f.state.requests.some(r => r.path === '/api/device/chat'), 'Opening Home must not submit inference')
  assert.deepEqual(f.state.errors, [])
})

test('first model discovery cannot activate the hosted setup outside its saved permission ceiling', async t => {
  const f = await fixture(t, true)
  let available = 0
  Object.assign(f.host, {modelsAvailable: () => {available++}})
  const original = await f.host.permissions.read()
  await f.login()
  assert.equal(available, 0); assert.deepEqual(await f.host.permissions.read(), original)
  const current = await f.channel().read(signal())
  assert.equal(current.models.selectionRequired, true)
  await f.send({action: 'apply-models', review: current.models.review!})
  await f.send({action: 'models'})
  assert.equal(available, 1)
  assert.ok((await f.host.permissions.read()).permissions.includes('existing-local-capability'))
})

test('hosted affinity grants no session and enrolls the original directory machine through ordinary custody', async t => {
  const f = await fixture(t, true), initial = await f.read()
  assert.equal(initial.accountId, f.state.accountId); assert.equal(initial.access, null)
  assert.equal(initial.phase, 'signed-out'); assert.equal(f.state.requests.length, 0)
  assert.equal(await f.store.read('BERRY_CLOUD'), null)
  const connected = await f.login()
  assert.equal(connected.phase, 'connected'); assert.ok(connected.access)
  assert.equal(f.state.enrollment!.machineId, f.record.hosted!.machineId)
  assert.equal(f.state.enrollment!.sessionBound, true)
  assert.ok(f.state.requests.some(r => r.path === `/api/hosted-machines/${f.state.machineId}`))
  assert.ok(!f.state.requests.some(r => r.path === '/api/local-machines' || r.path === '/api/enrollments' && r.method === 'GET'))
  const before = await f.store.read('BERRY_CLOUD')
  assert.equal((await f.reopen()).enrollmentId, initial.enrollmentId)
  assert.equal((await f.send({action: 'refresh'})).phase, 'connected')
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), before); assert.equal(f.state.grants, 1)
  const captured = JSON.stringify(await Array.fromAsync(f.history.read()))
  assert.ok(!captured.includes(f.state.active) && !captured.includes(f.state.machineKey))
})

test('hosted transport access stays private, preserves custody and is tied to the original hosted machine', async t => {
  for (const hosted of [false, true]) {
    const f = await fixture(t, hosted)
    await assert.rejects(f.channel().send({action: 'machine-access', id: randomUUID()}, signal()), /Sign in/)
    await f.login()
    f.hosting.active = true
    const id = hosted ? f.state.machineId : randomUUID()
    if (!hosted) await f.send({action: 'machines-create', id, profileRevision: f.hosting.profile!.revision})
    const before = await f.store.read('BERRY_CLOUD'), identity = await f.host.state.get('account', 'identity')
    const result = await f.channel().send({action: 'machine-access', id}, signal()) as Record<string, Json>
    assert.equal(result.contract, 'berry-hosted-connection-v1'); assert.equal(result.machineId, id)
    assert.equal(result.accountId, f.state.accountId); assert.equal(result.origin, f.record.origin)
    assert.deepEqual(await f.store.read('BERRY_CLOUD'), before)
    assert.deepEqual(await f.host.state.get('account', 'identity'), identity)
    assert.ok(!JSON.stringify(await f.read()).includes('bha1.'))
    assert.ok(!JSON.stringify(result).includes(f.state.active))
    if (hosted) {
      const count = f.state.requests.length
      await assert.rejects(f.channel().send({action: 'machine-access', id: randomUUID()}, signal()), /only to its own machine/)
      assert.equal(f.state.requests.length, count)
    }
    f.hosting.wrongOwner = true
    await assert.rejects(f.channel().send({action: 'machine-access', id}, signal()))
    f.hosting.wrongOwner = false
    await f.send({action: 'disconnect'})
    await assert.rejects(f.channel().send({action: 'machine-access', id}, signal()), /Sign in/)
  }
})

test('hosted renewal remains available during account observation but cannot survive concurrent logout', async t => {
  const f = await fixture(t, true); await f.login()
  let entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  f.state.request = async path => {if (path === '/api/catalog') {entered.resolve(); await release.promise}}
  const refresh = f.send({action: 'refresh'})
  await entered.promise
  try {
    const ticket = await f.channel().send({action: 'machine-access', id: f.state.machineId}, signal()) as Record<string, Json>
    assert.equal(ticket.machineId, f.state.machineId)
  } finally {release.resolve(); await refresh}
  entered = Promise.withResolvers<void>(); release = Promise.withResolvers<void>()
  f.state.request = async path => {if (path.endsWith('/access')) {entered.resolve(); await release.promise}}
  const pending = f.channel().send({action: 'machine-access', id: f.state.machineId}, signal())
  const refused = assert.rejects(pending)
  await entered.promise
  try {await f.send({action: 'disconnect'})} finally {release.resolve()}
  await refused
  assert.equal((await f.read()).access, null)
})

test('a wrong hosted account cannot retain a subject, session or enrollment', async t => {
  const f = await fixture(t, true), owner = f.state.accountId
  f.state.unavailable = '/api/account'
  assert.match((await f.login()).message, /could not verify this hosted account/)
  assert.equal(await f.store.read('BERRY_CLOUD'), null)
  f.state.unavailable = ''
  f.state.accountId = randomUUID()
  const refused = await f.login()
  assert.equal(refused.feedback, 'error'); assert.match(refused.message, /account that owns this hosted machine/)
  assert.equal(refused.access, null); assert.equal(f.state.logouts, 2)
  assert.equal(await f.store.read('BERRY_CLOUD'), null); assert.equal(f.state.grants, 0)
  assert.equal(((await f.host.state.get('account', 'identity')).value as {subject: string | null}).subject, null)
  assert.ok(!f.state.requests.some(r => r.path === '/api/account' && r.method === 'POST'))
  f.state.accountId = owner
  assert.equal((await f.login()).phase, 'connected')
})

test('hosted enrollment recovers its exact pending key after a lost acknowledgement', async t => {
  const f = await fixture(t, true)
  f.state.drop = 'enroll'
  await f.login()
  const pending = JSON.parse((await f.store.read('BERRY_CLOUD'))!.value).pending
  assert.ok(pending)
  await f.reopen()
  assert.equal((await f.send({action: 'resume'})).phase, 'connected')
  assert.equal(f.state.grants, 1); assert.equal(f.state.proposals.length, 2)
  assert.deepEqual(f.state.proposals[0], f.state.proposals[1])
  assert.equal(f.state.machineKey, pending.secret)
  assert.equal(f.state.requests.filter(r => r.path === '/api/local-machines').length, 0)
})

test('the built-in hosted account retains its exact projection and custody across State restoration', async t => {
  const f = await fixture(t, true)
  await f.channel().close()
  const manager = new ComponentManager(f.machine.state!, [])
  const account = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock, f.host.permissions, f.record.hosted)
  t.after(() => account.close())
  const first = await account.read(signal())
  assert.ok('hosted' in first)
  assert.deepEqual(first.hosted, f.record.hosted)
  const selection = await account.send({action: 'select-server', version: first.server!.version, origin: 'https://different.example.test'}, signal()) as View
  assert.equal(selection.feedback, 'error')
  const signed = await account.send({action: 'signin', email: 'fixture@example.invalid', password: 'controlled-password'}, signal()) as View
  assert.equal(signed.phase, 'connected')
  const credential = await f.store.read('BERRY_CLOUD'), retained = await retainCloudAccount(f.machine.state!)
  assert.deepEqual(retained.find(v => v.key === 'hosted')!.value, f.record.hosted)
  const restored = await compose(new MemoryStore(), [], 1)
  t.after(() => restored.close())
  await restored.state!.setBatch(retained.map(v => ({...v, version: 0})))
  const secrets = new Secrets(restored.state!, f.store.storeIdentity)
  secrets.admit('vault', 'Fixture Vault', f.store)
  const selections = new ComponentManager(restored.state!, [])
  const open = (projection = f.record.hosted) => openCloudAccount(restored, secrets, selections, f.host.clock, undefined, projection)
  for (const change of [{machineId: randomUUID()}, {accountId: randomUUID()}, {origin: 'https://different.example.test'}]) {
    await assert.rejects(open({...f.record.hosted!, ...change}), /original hosted account projection/)
  }
  await assert.rejects(openCloudAccount(restored, secrets, selections, f.host.clock), /original hosted account projection/)
  const next = await open()
  t.after(() => next.close())
  let current = await next.read(signal())
  for (let attempt = 0; 'verifying' in current && current.verifying && attempt < 500; attempt++) {await delay(10); current = await next.read(signal())}
  assert.ok('hosted' in current)
  assert.equal(current.enrollmentId, signed.enrollmentId); assert.ok(current.access)
  assert.notEqual(current.machineId, first.machineId, 'Internal reset identity is independent of the directory machine')
  assert.deepEqual(current.hosted, first.hosted); assert.deepEqual(await f.store.read('BERRY_CLOUD'), credential)
  assert.equal(f.state.grants, 1); assert.equal(f.state.logouts, 0)
})

test('a host projection cannot adopt an existing ordinary account configuration', async t => {
  const f = await fixture(t, true), manager = new ComponentManager(f.machine.state!, [])
  const local = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => local.close())
  await assert.rejects(openCloudAccount(f.machine, f.secrets, manager, f.host.clock, undefined, f.record.hosted), /cannot adopt/)
  assert.equal((await f.machine.state!.get('machine.cloud-account', 'hosted')).value, null)
})

test('mail reads allocate nothing; names, aliases and machine permissions use the account transport', async t => {
  const f = await fixture(t)
  await f.login()
  f.mail.machines.push({id: f.state.machineId, accountId: f.state.accountId, kind: 'local'})
  const initial = await f.send({action: 'mail-refresh'})
  assert.equal(initial.mail!.data!.thisMachineId, f.state.machineId)
  assert.equal(initial.mail!.data!.directory.delivery, 'not-connected')
  assert.equal(f.mail.boxes.length, 0)
  await f.send({action: 'mail-default'})
  const box = f.mail.boxes[0]!
  const renamed = await f.send({action: 'mail-rename', id: box.id, expectedRevision: '1', handle: 'my-address'})
  assert.equal(renamed.mail!.data!.directory.mailboxes[0]!.address, 'my-address@mail.example.test')
  assert.deepEqual(renamed.mail!.data!.directory.mailboxes[0]!.aliases, [box.address])
  await f.send({action: 'mail-access', id: box.id, machineId: f.state.machineId, expectedRevision: '0', mode: 'read-send'})
  const revoked = await f.send({action: 'mail-access', id: box.id, machineId: f.state.machineId, expectedRevision: '1', mode: 'none'})
  assert.equal(revoked.mail!.data!.directory.access[0]!.mode, 'none')
  assert.equal(f.mail.boxes.length, 1)
  assert.deepEqual(f.state.errors, [])
})

test('lost mail acknowledgements retain the original proposal through reconstruction without duplicate allocation', async t => {
  const f = await fixture(t); await f.login()
  const id = randomUUID(); f.mail.drop = true
  const unknown = await f.send({action: 'mail-create', id})
  const pending = unknown.mail!.pending!
  assert.deepEqual(pending.input, {action: 'mail-create', id})
  assert.equal(f.mail.boxes.length, 1)
  await f.reopen(); await f.send({action: 'refresh'})
  assert.deepEqual((await f.read()).mail!.pending, pending)
  await f.send({action: 'mail-create', id: randomUUID()})
  assert.equal(f.mail.boxes.length, 1)
  const result = await f.send({action: 'mail-resume', requestId: pending.requestId})
  assert.equal(result.mail!.pending, null)
  assert.equal(result.mail!.data!.directory.mailboxes[0]!.id, id)
  assert.equal(f.mail.boxes.length, 1)
  assert.deepEqual(f.state.errors, [])
})

test('confirmed input refusals clear only a new proposal; uncertainty followed by conflict needs inspection', async t => {
  const f = await fixture(t); await f.login(); await f.send({action: 'mail-default'})
  const box = f.mail.boxes[0]!
  const refused = await f.send({action: 'mail-rename', id: box.id, expectedRevision: '1', handle: 'support'})
  assert.match(refused.mail!.message, /reserved/)
  assert.equal(refused.mail!.pending, null)
  assert.equal(refused.phase, 'connected')
  f.mail.drop = true
  const unknown = await f.send({action: 'mail-rename', id: box.id, expectedRevision: '1', handle: 'first-change'})
  f.mail.handle(`/api/mailboxes/${box.id}/name`, 'POST', {expectedRevision: '2', handle: 'other-machine'})
  const pending = unknown.mail!.pending!
  const conflict = await f.send({action: 'mail-resume', requestId: pending.requestId})
  assert.deepEqual(conflict.mail!.pending, pending)
  await f.send({action: 'mail-refresh'})
  assert.equal((await f.read()).mail!.data!.directory.mailboxes[0]!.handle, 'other-machine')
  await f.send({action: 'mail-dismiss', requestId: pending.requestId})
  assert.equal((await f.read()).mail!.pending, null)
  assert.equal(f.mail.boxes[0]!.handle, 'other-machine')
})

test('unavailable and foreign mail observations do not replace retained data or break the account', async t => {
  const f = await fixture(t); await f.login(); await f.send({action: 'mail-default'})
  const data = (await f.read()).mail!.data
  f.mail.foreign = true
  const invalid = await f.send({action: 'mail-refresh'})
  assert.equal(invalid.phase, 'connected'); assert.equal(invalid.mail!.fresh, false)
  assert.deepEqual(invalid.mail!.data, data)
  f.mail.unavailable = true
  assert.match((await f.send({action: 'mail-refresh'})).mail!.message, /not available/)
  f.state.expires = true
  const expired = await f.send({action: 'mail-refresh'})
  assert.equal(expired.mail, null)
  assert.equal(expired.access, null)
})

test('malformed success retains mail intent and invalid retained proposals cannot dispatch', async t => {
  const f = await fixture(t); await f.login(); f.mail.malformed = true
  const unknown = await f.send({action: 'mail-create', id: randomUUID()})
  assert.ok(unknown.mail!.pending)
  const saved = await f.host.state.get('account', 'mail-request')
  assert.ok(saved.value && typeof saved.value === 'object' && !Array.isArray(saved.value))
  await f.host.state.set('account', 'mail-request', saved.version, {...saved.value,
    input: {action: 'mail-rename', id: f.mail.boxes[0]!.id, expectedRevision: '1', handle: '../invalid'}})
  const before = f.mail.requests.length
  await f.send({action: 'mail-resume', requestId: unknown.mail!.pending!.requestId})
  assert.equal(f.mail.requests.length, before)
  assert.ok((await f.read()).mail!.pending)
})

test('the Cloud view is admitted through the real machine HTTP host and exposes only local observations', async t => {
  const f = await fixture(t), token = 'controlled-host-access-' + randomUUID()
  const host = new Host(f.machine, {token, limits: {calls: 1, steps: 4, concurrency: 1, timeout: 10000}}, new SystemClock(), [f.channel()])
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token}, fetch, 'poll')
  const before = await api.resource(f.channel().name, signal()) as View
  assert.equal(before.phase, 'signed-out')
  assert.equal(f.state.grants, 0)
  assert.equal(before.enrollmentId, (await f.read()).enrollmentId)
  const connected = await api.resource('account', signal(), {action: 'signin', email: 'fixture@example.invalid', password: 'controlled-password'}) as View
  assert.equal(connected.phase, 'connected')
  assert.ok(!JSON.stringify(connected).includes(f.state.active))
  assert.equal(JSON.parse((await f.store.read('BERRY_CLOUD'))!.value).session, f.state.active)
  assert.ok(!JSON.stringify(await Array.fromAsync(f.history.read())).includes('controlled-password'))
})

test('the built-in account exists without an installed Cloud package or provider credentials', async t => {
  const history = new MemoryStore(), machine = await compose(history, [], 1)
  const components = await new HostComponents(undefined, [], {packages: []}).open()
  t.after(async () => {await components.close(); await machine.close()})
  await components.bind(machine, [], {version: 'fixture', entries: () => []})
  const channel = components.channels(machine).find(channel => channel.name === 'account')
  assert.ok(channel)
  assert.equal((await channel.read(signal()) as View).phase, 'signed-out')
  assert.deepEqual(components.activeProviders(machine).map(provider => provider.describe().models), [[]])
})

test('migration cannot enable a disabled Cloud selection or discard its custody', async t => {
  const f = await fixture(t); await f.login()
  const pkg = {id: 'berry-cloud', revision: '1', dependencies: [], capabilities: [], configuration: {type: 'object' as const, additionalProperties: true}}
  const manager = new ComponentManager(f.machine.state!, [pkg])
  const original = await manager.select('cloud', 0, {package: pkg.id, revision: pkg.revision, enabled: false, configuration: {origin: f.record.origin, secret: f.record.secret}})
  const credential = await f.store.read('BERRY_CLOUD'), identity = await f.read()
  await assert.rejects(openCloudAccount(f.machine, f.secrets, manager, f.host.clock), /selection is disabled/)
  assert.deepEqual(await manager.read('cloud'), original)
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), credential)
  assert.equal((await f.read()).enrollmentId, identity.enrollmentId)
  assert.equal((await f.machine.state!.get('machine.cloud-account', 'configuration')).value, null)
})

test('migration preserves original State, custody, enrollment and accepted model bindings without an installation', async t => {
  const f = await fixture(t); await f.login(); await f.reopen()
  const old = f.channel(), model = old.describe().models[0]!, binding = modelBindingVersion(old.connect(model, undefined, fetch, f.host.clock))
  const before = await f.read(), custody = await f.store.read('BERRY_CLOUD')
  const pkg = {id: 'berry-cloud', revision: '1', dependencies: [], capabilities: [], configuration: {type: 'object' as const, additionalProperties: true}}
  const manager = new ComponentManager(f.machine.state!, [pkg])
  await manager.select('cloud', 0, {package: pkg.id, revision: pkg.revision, enabled: true, configuration: {origin: f.record.origin, secret: f.record.secret}})
  await old.close()
  const migrated = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => migrated.close())
  assert.equal((await manager.read('cloud')).selection, null)
  assert.equal((await migrated.read(signal()) as View).enrollmentId, before.enrollmentId)
  assert.equal(modelBindingVersion(migrated.connect(model, undefined, fetch, f.host.clock)), binding)
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), custody)
  await migrated.close()
  const reopened = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => reopened.close())
  assert.equal((await reopened.read(signal()) as View).enrollmentId, before.enrollmentId)
})

test('server selection fences old access, isolates origin custody and restores original connection evidence', async t => {
  const f = await fixture(t); await f.login(); await f.reopen()
  const pkg = {id: 'berry-cloud', revision: '1', dependencies: [], capabilities: [], configuration: {type: 'object' as const, additionalProperties: true}}
  const manager = new ComponentManager(f.machine.state!, [pkg])
  await manager.select('cloud', 0, {package: pkg.id, revision: pkg.revision, enabled: true, configuration: {origin: f.record.origin, secret: f.record.secret}})
  await f.channel().close()
  const account = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => account.close())
  const before = await account.read(signal()), initial = await f.machine.state!.get('machine.cloud-account', 'configuration')
  const originalModel = account.describe().models[0]!, binding = modelBindingVersion(account.connect(originalModel, undefined, fetch, f.host.clock))
  assert.ok(before.server?.choices.some(choice => choice.origin === 'http://127.0.0.1:8788'))
  const change = {action: 'select-server', origin: 'http://127.0.0.1:8788', version: before.server!.version}
  assert.equal((await account.send(change, signal()) as Account).feedback, 'error', 'A signed-in connection cannot be redirected')
  assert.deepEqual(await f.machine.state!.get('machine.cloud-account', 'configuration'), initial)
  await account.send({action: 'disconnect'}, signal())
  const custody = await f.store.read('BERRY_CLOUD')
  const purchase = {id: randomUUID(), priceId: 'price_original'}
  await f.host.state.set('account', 'purchase', 0, purchase)
  for (const origin of ['http://example.com', 'https://user:secret@example.com', 'https://example.com/path', 'https://example.com?query=1']) {
    assert.equal((await account.send({...change, origin}, signal()) as Account).feedback, 'error')
    assert.deepEqual(await f.machine.state!.get('machine.cloud-account', 'configuration'), initial)
  }
  assert.equal((await account.send({...change, version: 0}, signal()) as Account).feedback, 'error', 'Stale selection cannot overwrite a newer choice')
  const selected = await account.send(change, signal()) as Account
  assert.equal(selected.phase, 'server-changed'); assert.equal(selected.access, null)
  await assert.rejects(account.send({action: 'refresh'}, signal()), /Reopen the machine/)
  await account.close()
  const dev = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => dev.close())
  const development = await dev.read(signal())
  assert.equal(development.origin, change.origin); assert.equal(development.phase, 'signed-out')
  assert.notEqual(development.enrollmentId, before.enrollmentId)
  assert.equal(development.pendingPurchase, null); assert.deepEqual(dev.describe().models, [])
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), custody, 'No original credential is copied or erased')
  await dev.send({action: 'select-server', origin: f.record.origin, version: development.server!.version}, signal())
  await dev.close()
  const restored = await openCloudAccount(f.machine, f.secrets, manager, f.host.clock)
  t.after(() => restored.close())
  const returned = await restored.read(signal())
  assert.equal(returned.enrollmentId, before.enrollmentId); assert.equal(returned.accountId, before.accountId)
  assert.deepEqual(returned.pendingPurchase, purchase)
  assert.equal(modelBindingVersion(restored.connect(originalModel, undefined, fetch, f.host.clock)), binding)
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), custody)
})

test('native account export and confirmed closure keep passwords out of machine History and secret custody', async t => {
  const f = await fixture(t); await f.login()
  const page = await f.channel().send({action: 'account-export', section: 'profile', after: ''}, signal())
  assert.deepEqual(page, {contract: 'berry-account-export-v1', accountId: f.state.accountId, section: 'profile', items: [], next: null})
  const id = randomUUID(), password = 'private-close-password'
  assert.deepEqual(await f.channel().send({action: 'close-account', id, password}, signal()), {closure: {id}})
  assert.deepEqual(await f.channel().send({action: 'withdraw-closure', id}, signal()), {closure: null})
  assert.ok(!JSON.stringify(await Array.fromAsync(f.history.read())).includes(password))
  assert.ok(!JSON.stringify(await f.store.read('BERRY_CLOUD')).includes(password))
})

test('machine subscription requests survive lost replies and reconstruction with their exact original identity', async t => {
  const f = await fixture(t); await f.login()
  const proposal = {id: randomUUID(), subscriptionId: 'sub_fixture', expected: `sha256:${'a'.repeat(64)}`, change: 'cancel' as const}
  f.state.drop = 'subscription'
  await f.send({action: 'subscription', ...proposal})
  assert.deepEqual(readAccount(await f.channel().read(signal())).pendingSubscription, proposal)
  await f.reopen()
  await f.send({action: 'refresh'})
  assert.deepEqual(readAccount(await f.channel().read(signal())).pendingSubscription, proposal)
  assert.match((await f.send({action: 'subscription', ...proposal, id: randomUUID()})).message, /original saved subscription/)
  await f.send({action: 'subscription', ...proposal})
  assert.equal(readAccount(await f.channel().read(signal())).pendingSubscription, null)
})

test('native forms retain no password and signup allocates no machine; profile and purchase recovery share the account', async t => {
  const f = await fixture(t)
  const signup = await f.send({action: 'signup', email: 'fixture@example.invalid', password: 'controlled-password', name: 'Fixture'})
  assert.equal(signup.phase, 'signed-out'); assert.match(signup.message, /Check your email/)
  assert.equal(f.state.machineId, ''); assert.equal(await f.store.read('BERRY_CLOUD'), null)
  await f.login()
  await f.send({action: 'profile', name: 'Updated name'})
  assert.equal(f.state.profileName, 'Updated name')
  const purchase = {action: 'checkout', id: randomUUID(), priceId: 'price_fixture'}
  f.state.drop = 'purchase'
  await f.send(purchase)
  await f.reopen(); await f.send({action: 'refresh'})
  assert.match((await f.send({...purchase, id: randomUUID()})).message, /original saved purchase/)
  await f.send(purchase)
  assert.equal(f.state.purchases.length, 1)
  assert.ok(!JSON.stringify(await Array.fromAsync(f.history.read())).includes('controlled-password'))
})

test('account forms validate before dispatch, trim email and retain their observed phase while signing in', async t => {
  const f = await fixture(t)
  const refused = await f.send({action: 'signup', email: 'invalid@', name: 'Person', password: 'controlled-password'})
  assert.equal(refused.phase, 'signed-out'); assert.equal(refused.feedback, 'error'); assert.equal(f.state.forms.length, 0)
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => {entered = resolve}), held = new Promise<void>(resolve => {release = resolve})
  f.state.signin = async () => {entered(); await held}
  const pending = f.send({action: 'signin', email: '  fixture@example.invalid  ', password: 'controlled-password'})
  try {
    await started
    const observed = await f.read()
    assert.equal(observed.phase, 'signed-out'); assert.equal(observed.busy, true)
    const mutations = f.state.requests.filter(request => request.method !== 'GET').length
    assert.deepEqual(await f.channel().send({action: 'providers'}, signal()),
      {providers: ['google'], applicationOrigin: 'https://app.example.test'})
    assert.equal(f.state.requests.filter(request => request.method !== 'GET').length, mutations)
    assert.equal((await f.read()).busy, true, 'Provider discovery does not finish or replace the original sign-in')
    await assert.rejects(f.login(), /Wait for the current account action/)
  } finally {release()}
  const signedIn = await pending
  assert.equal(signedIn.phase, 'connected'); assert.equal(signedIn.feedback, 'success')
  assert.equal((await f.send({action: 'disconnect'})).feedback, 'success')
  assert.ok(!JSON.stringify(await Array.fromAsync(f.history.read())).includes('controlled-password'))
})

test('a declined password after session expiry keeps the sign-in form available', async t => {
  const f = await fixture(t)
  await f.login(); f.state.expires = true
  assert.equal((await f.send({action: 'refresh'})).phase, 'expired')
  const refused = await f.send({action: 'signin', email: 'fixture@example.invalid', password: 'wrong-fixture-password'})
  assert.equal(refused.phase, 'expired'); assert.equal(refused.feedback, 'error')
  assert.match(refused.message, /email or password is incorrect/)
  await f.send({action: 'reset', email: 'fixture@example.invalid'})
  const afterReset = await f.send({action: 'signin', email: 'fixture@example.invalid', password: 'wrong-fixture-password'})
  assert.equal(afterReset.phase, 'signed-out'); assert.equal(afterReset.feedback, 'error')
  assert.equal((await f.login()).phase, 'connected')
})

test('client access requires a current verified human session after every restart and never exposes its credential', async t => {
  const f = await fixture(t)
  assert.equal((await f.read()).access, null)
  const signedIn = await f.login()
  assert.ok(signedIn.access && signedIn.access.until <= Date.now() + 60000)
  const checks = f.state.sessionChecks
  const reopened = await f.reopen()
  assert.equal(reopened.access, null, 'A restart grants no verified lease before Cloud confirms the session')
  assert.equal(reopened.verifying, true, 'The saved sign-in opens the local machine while it is confirmed')
  assert.ok((await f.verified()).access)
  assert.ok(f.state.sessionChecks > checks, 'Restart must verify the saved session')
  f.state.expires = true
  await f.reopen()
  const revoked = await f.verified()
  assert.equal(revoked.access, null); assert.equal(revoked.phase, 'expired'); assert.equal(revoked.verifying, undefined)
  assert.equal(revoked.enrollmentId, signedIn.enrollmentId)
  assert.ok(JSON.parse((await f.store.read('BERRY_CLOUD'))!.value).session, 'Lost access retains original custody for explicit recovery')
  assert.ok(!JSON.stringify(revoked).includes(f.state.active))
})

test('machine credential refusal after reopening does not expire the human session or replace its custody', async t => {
  const f = await fixture(t)
  await f.login()
  const before = await f.store.read('BERRY_CLOUD'), session = f.state.active, enrollment = f.state.enrollment!.id
  await f.reopen()
  // The directory no longer accepts this machine key; the person's sign-in
  // remains valid. A reset/restart must not turn this into a login screen.
  f.state.machineKey = 'different-machine-key'
  const result = await f.send({action: 'refresh'})
  assert.equal(result.phase, 'pending'); assert.ok(result.access)
  assert.match(result.message, /account is signed in/)
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), before)
  assert.equal(f.state.active, session); assert.equal(f.state.logouts, 0)
  assert.equal((await f.read()).phase, 'pending'); assert.ok((await f.read()).access)
  const restored = await f.send({action: 'resume'})
  assert.equal(restored.phase, 'connected'); assert.ok(restored.access)
  assert.equal(restored.enrollmentId, enrollment); assert.equal(f.state.active, session)
  assert.equal(f.state.logouts, 0)
  // A real revocation of the human session still closes access immediately.
  f.state.expires = true
  const expired = await f.send({action: 'session'})
  assert.equal(expired.phase, 'expired'); assert.equal(expired.access, null)
})

test('session revalidation observes revocation and the actual expiration bounds client access', async t => {
  const f = await fixture(t)
  await f.login()
  f.state.sessionExpiresAt = new Date(Date.now() + 5000).toISOString()
  assert.equal((await f.send({action: 'session'})).access?.until, Date.parse(f.state.sessionExpiresAt))
  f.state.sessionExpiresAt = new Date(Date.now() - 1).toISOString()
  const expired = await f.send({action: 'session'})
  assert.equal(expired.access, null); assert.equal(expired.phase, 'expired')
})

test('temporary Cloud loss preserves only the original verified lease and recovers without signing in', async t => {
  const f = await fixture(t), original = await f.login()
  let now = Date.now()
  t.mock.method(f.host.clock, 'now', () => now)
  const secret = await f.store.read('BERRY_CLOUD'), grants = f.state.grants
  f.state.unavailable = '/api/auth/get-session'
  now += 46000
  const interrupted = await f.read()
  assert.equal(interrupted.phase, 'unavailable')
  assert.deepEqual(interrupted.access, original.access, 'Failed early renewal cannot shorten or extend the verified lease')
  assert.deepEqual(interrupted.profile, original.profile)
  const checks = f.state.sessionChecks
  await f.read(); assert.equal(f.state.sessionChecks, checks, 'Recovery is rate limited')
  now = original.access!.until + 1
  assert.equal((await f.read()).access, null, 'An outage cannot extend access beyond its original deadline')
  f.state.unavailable = ''; now += 10001
  await f.read()
  const recovered = await f.verified()
  assert.equal(recovered.phase, 'saved'); assert.ok(recovered.access)
  assert.equal((await f.send({action: 'refresh'})).phase, 'connected')
  assert.deepEqual(await f.store.read('BERRY_CLOUD'), secret)
  assert.equal(f.state.grants, grants, 'Read recovery must not reenroll or rotate credentials')
  f.state.expires = true
  assert.equal((await f.send({action: 'session'})).access, null, 'Confirmed revocation still takes effect immediately')
})

test('account refusal retains bounded route and status diagnostics without credential material or another request', async t => {
  const f = await fixture(t)
  await f.login()
  f.state.unavailable = '/api/auth/get-session'
  const checks = f.state.sessionChecks
  await f.send({action: 'session'})
  const view = await f.channel().read(signal()) as Record<string, Json>
  const failure = view.connectionFailure as Record<string, Json>
  assert.equal(failure.path, '/api/auth/get-session')
  assert.equal(failure.method, 'GET'); assert.equal(failure.stage, 'response'); assert.equal(failure.status, 503)
  assert.equal(f.state.sessionChecks, checks + 1)
  assert.equal(typeof failure.at, 'number')
  assert.ok(!JSON.stringify(failure).includes(f.state.active))
  assert.ok(!JSON.stringify(failure).includes('disableRefresh'))
})

test('account details and resume checks cannot turn temporary transport loss into logout', async t => {
  const f = await fixture(t), original = await f.login()
  let now = Date.now()
  t.mock.method(f.host.clock, 'now', () => now)
  f.state.unavailable = '/api/billing'
  const incomplete = await f.send({action: 'refresh'})
  assert.equal(incomplete.phase, 'unavailable'); assert.ok(incomplete.access)
  assert.deepEqual(incomplete.profile, original.profile)
  f.state.unavailable = '/api/auth/get-session'
  const resumed = await f.send({action: 'session'})
  assert.deepEqual(resumed.access, incomplete.access)
  assert.equal(resumed.phase, 'unavailable')
  f.state.unavailable = ''; now += 10001
  assert.equal((await f.read()).phase, 'saved', 'A valid lease must not suppress automatic recovery after a short outage')
  assert.equal((await f.send({action: 'refresh'})).phase, 'connected')
  f.state.unavailable = '/api/auth/get-session'
  assert.equal((await f.reopen()).access, null, 'A new owner cannot trust the previous owner\'s lease during an outage')
  f.state.unavailable = ''
  assert.ok((await f.send({action: 'session'})).access)
  assert.equal((await f.send({action: 'refresh'})).phase, 'connected')
})

test('all observers lose access before remote logout completes, including uncertain logout', async t => {
  const f = await fixture(t), original = await f.login()
  let release!: () => void, entered!: () => void
  const pending = new Promise<void>(resolve => {release = resolve}), started = new Promise<void>(resolve => {entered = resolve})
  f.state.logout = async () => {entered(); await pending}
  const signingOut = f.send({action: 'disconnect'})
  try {
    await started
    const during = await f.read()
    assert.equal(during.access, null); assert.equal(during.busy, true); assert.equal(during.phase, 'disconnecting')
    assert.equal(during.enrollmentId, original.enrollmentId)
    f.state.failLogout = true
  } finally {release()}
  assert.equal((await signingOut).access, null)
  assert.equal((await f.reopen()).access, null)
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
  const changed = new CloudAccount(f.host, {...f.record, origin: 'https://example.invalid'})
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

test('model discovery is explicit, scoped and retained across reopening without replacing accepted resources', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.channel().describe().models, [])
  await f.login()
  assert.equal(f.state.discoveries, 1)
  const saved = await f.send({action: 'models'})
  assert.equal(saved.models.available, 1); assert.equal(saved.models.applied, 0); assert.equal(saved.models.reopenRequired, true)
  assert.deepEqual(f.channel().describe().models, [], 'Refresh cannot mutate the current host inventory')
  await f.reopen()
  assert.equal(f.state.discoveries, 2, 'Opening and reading a machine must work without discovery IO')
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
  assert.ok(current instanceof CloudGeneration)
  await assert.rejects(current.authorize(), /original Cloud account connection/)
  assert.equal(await current.recover(current.prepare({instructions: 'Reply', tools: [], turns: []}, first.defaults), {id: 'machine/call/1/0', signal: signal()}), undefined)
  await f.send({action: 'resume'})
  await current.authorize()
  await assert.rejects(resource.authorize(), /abort/i, 'Closed owners cannot retain credential access')
})


test('hosted creation retains its exact State intent across lost acknowledgement, owner restart and changed configuration', async t => {
  const f = await fixture(t); f.hosting.active = true; await f.login()
  const first = await f.send({action: 'machines-refresh'})
  assert.ok(first.hosting!.fresh); assert.equal(f.hosting.machines.length, 0)
  const request = {action: 'machines-create', id: randomUUID(), profileRevision: first.hosting!.data!.profile!.revision}
  f.hosting.drop = true
  const unknown = await f.send(request)
  assert.equal(unknown.phase, 'connected'); assert.equal(unknown.feedback, 'error')
  assert.deepEqual(unknown.hosting!.pending!.input, request)
  assert.equal(f.hosting.machines.length, 1)
  assert.equal(f.state.grants, 1, 'Creating another machine does not enroll this machine again')
  await f.reopen(); await f.send({action: 'refresh'})
  f.hosting.profile = null
  const replaced = await f.send({...request, id: randomUUID()})
  assert.equal(replaced.feedback, 'error'); assert.equal(f.hosting.machines.length, 1)
  const accepted = await f.send({action: 'machines-resume'})
  assert.equal(accepted.hosting!.pending, null); assert.equal(accepted.hosting!.data!.selected!.id, request.id)
  const proposals = f.hosting.requests.filter(r => r.method === 'POST')
  assert.equal(proposals.length, 2); assert.deepEqual(proposals[0]!.input, proposals[1]!.input)
  assert.equal(f.hosting.machines.length, 1); assert.deepEqual(f.state.errors, [])
})

test('hosted stop recovery uses the original revision and inventory reads never mutate machines', async t => {
  const f = await fixture(t); f.hosting.active = true; await f.login()
  const request = {action: 'machines-create', id: randomUUID(), profileRevision: f.hosting.profile!.revision}
  await f.send(request)
  f.hosting.drop = true
  const stopped = await f.send({action: 'machines-desire', id: request.id, expectedRevision: '1', desired: 'stopped'})
  assert.equal(stopped.feedback, 'error'); assert.equal(f.hosting.machines[0]!.desired, 'stopped')
  const before = f.hosting.requests.filter(r => r.method !== 'GET').length
  const read = await f.send({action: 'machines-refresh', id: request.id})
  assert.equal(read.hosting!.data!.selected!.revision, '2'); assert.ok(read.hosting!.pending)
  assert.equal(f.hosting.requests.filter(r => r.method !== 'GET').length, before)
  await f.reopen(); await f.send({action: 'refresh'})
  const resumed = await f.send({action: 'machines-resume'})
  assert.equal(resumed.hosting!.pending, null); assert.equal(f.hosting.machines[0]!.revision, '2')
  const stale = await f.send({action: 'machines-desire', id: request.id, expectedRevision: '1', desired: 'running'})
  assert.equal(stale.feedback, 'error'); assert.equal(stale.hosting!.pending, null)
  assert.equal(f.hosting.machines[0]!.desired, 'stopped')
  assert.deepEqual(f.state.errors, [])
})

test('hosted observations refuse wrong ownership, retain uncertain effects and hide on logout', async t => {
  const f = await fixture(t); f.hosting.active = true; await f.login()
  f.hosting.wrongOwner = true
  const unknown = await f.send({action: 'machines-create', id: randomUUID(), profileRevision: f.hosting.profile!.revision})
  assert.equal(unknown.feedback, 'error'); assert.ok(unknown.hosting!.pending); assert.equal(unknown.hosting!.data, null)
  const pending = unknown.hosting!.pending!
  const other = await f.send({action: 'machines-dismiss', requestId: randomUUID()})
  assert.ok(other.hosting!.pending)
  const cleared = await f.send({action: 'machines-dismiss', requestId: pending.requestId})
  assert.equal(cleared.hosting!.pending, null); assert.equal(f.hosting.machines.length, 1, 'Forgetting a local proposal does not stop or delete its remote effect')
  f.hosting.wrongOwner = false
  await f.send({action: 'machines-refresh'})
  assert.equal((await f.send({action: 'disconnect'})).hosting, null)
  assert.deepEqual(f.state.errors, [])
})


test('Cloud Live discovery retains its funded session profile without a provider key or a finite-generation alias', async t => {
  const f = await fixture(t)
  const live = {profile: 'berry-cloud-gemini-live-v1', reservation: 'reported-session-tokens-v1',
    revision: address('cloud-live-discovery'), service: 'voice', model: 'gemini-3.8-live', meter: profile.meter,
    contextTokens: 131072, outputTokens: 2048, maxDurationSeconds: 1800, maxTurns: 256, tools: true, expiresAt: profile.expiresAt} as const
  f.state.models = [profile, live]
  await f.login(); await f.send({action: 'models'}); await f.reopen()
  const selected = f.channel().describe().models.find(model => model.interaction === 'session')!
  assert.equal(selected.funding, 'account-quota'); assert.equal(selected.pricing, null)
  assert.equal(selected.provider, 'cloud')
  const model = f.channel().connect(selected, undefined, fetch, f.host.clock)
  assert.ok(model instanceof CloudGeminiLiveResource)
  assert.ok(!(model instanceof CloudGeneration))
  const prepared = model.prepare({instructions: 'Answer briefly.', tools: []}, selected.defaults)
  assert.ok(prepared)
  assert.throws(() => f.channel().connect(selected, 'personal-provider-key', fetch, f.host.clock), /managed account custody/)
  const identity = model.identity
  f.state.models = [profile]
  await f.send({action: 'models'}); await f.reopen()
  const retained = f.channel().describe().models.find(model => model.interaction === 'session')!
  const unavailable = f.channel().connect(retained, undefined, fetch, f.host.clock)
  assert.equal(unavailable.identity, identity); assert.match(unavailable.unavailable!, /unavailable/)
  assert.ok(unavailable instanceof CloudGeminiLiveResource)
  assert.throws(() => unavailable.prepare({instructions: '', tools: []}, retained.defaults), /unavailable/)
})
