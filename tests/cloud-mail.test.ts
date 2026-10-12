import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {test, type TestContext} from 'node:test'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {CloudMailComponent} from '../components/mail/cloud-component.ts'
import {CloudMailResource} from '../components/mail/cloud.ts'
import {Mail} from '../components/mail/mail.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {componentCapabilities} from '../machine/component-capabilities.ts'

async function fixture(t: TestContext) {
  const accountId = randomUUID(), enrollmentId = randomUUID(), mailboxId = randomUUID(), machineId = randomUUID(), secret = randomBytes(32).toString('base64url')
  const box = {id: mailboxId, accountId, domain: 'mail.example.test', handle: 'owned-mail', address: 'owned-mail@mail.example.test', aliases: [], isDefault: true, revision: '1', createdAt: new Date().toISOString()}
  const access = {mailboxId, machineId, mode: 'read-send' as const, revision: '1'}
  const profile = {profile: 'berry-cloud-mail-v1' as const, revision: 'sha256:' + 'a'.repeat(64), service: 'mail', meter: 'sha256:' + 'b'.repeat(64), domain: box.domain,
    expiresAt: new Date(Date.now()+60_000).toISOString(), maximumRecipients: 10, maximumTextBytes: 16_384}
  let posts = 0, reads = 0, revoked = false, lose = false, credentialReads = 0
  const requests = new Map<string, {id: string; periodId: string; serviceRevision: string; input: string}>()
  const server = createServer((req, res) => {void (async () => {
    assert.equal(req.headers.authorization, 'Bearer ' + secret); assert.equal(req.headers['x-berry-enrollment-id'], enrollmentId)
    if (revoked) {res.writeHead(401); res.end(); return}
    res.setHeader('content-type', 'application/json')
    const url = new URL(req.url!, 'http://localhost')
    if (url.pathname === '/api/device/mailboxes') {res.end(JSON.stringify({contract: 'berry-cloud-mail-v1', accountId, enrollmentId, delivery: 'connected', profiles: [profile], mailboxes: [{mailbox: box, access}]})); return}
    if (req.method === 'POST') {
      assert.equal(url.pathname, '/api/device/mail/send'); posts++
      const chunks = []; for await (const chunk of req) chunks.push(chunk)
      const request = JSON.parse(Buffer.concat(chunks).toString()); requests.set(request.id, request)
      if (lose) {req.socket.destroy(); return}
      res.statusCode = 202; res.end(JSON.stringify(page(request))); return
    }
    if (url.pathname.startsWith('/api/device/operations/')) {
      const request = requests.get(url.pathname.split('/').at(-1)!)!
      res.end(JSON.stringify(page(request))); return
    }
    if (url.pathname === `/api/device/mailboxes/${mailboxId}/messages`) {
      const after = url.searchParams.get('after')
      res.end(JSON.stringify({ids: after === '0' ? ['1'] : [], cursor: '1'})); return
    }
    assert.equal(url.pathname, `/api/device/mailboxes/${mailboxId}/messages/1`); reads++
    res.end(JSON.stringify({id: '1', providerId: '11111111-1111-1111-1111-111111111111', mailboxId, from: 'sender@example.test', to: [box.address],
      subject: 'Original incoming subject', text: 'Original incoming bytes', html: null, attachments: [], attachmentContent: 'not-retained', trust: 'external-correspondence'}))
  })().catch(error => {res.destroy(error)})})
  function page(request: {id: string; periodId: string; serviceRevision: string; input: string}) {
    const providerId = '22222222-2222-2222-2222-222222222222'
    const requestHash = 'sha256:' + createHash('sha256').update(JSON.stringify([
      'berry-cloud-chat-v1', request.id, request.periodId, request.serviceRevision, request.input,
    ])).digest('hex')
    return {contract: 'berry-cloud-operation-v1', enrollmentId, id: request.id, requestHash, phase: 'settled', periodId: '33333333-3333-3333-3333-333333333333',
      lines: [{meter: profile.meter, unit: 'message', reserved: '1', charged: '1'}], after: 4, hasMore: false,
      observations: [{sequence: 1, kind: 'transport', providerId: null, detail: {status: 200, format: 'json'}, bodyBase64: ''},
        {sequence: 2, kind: 'chunk', providerId: null, detail: {}, bodyBase64: Buffer.from(JSON.stringify({id: providerId})).toString('base64')},
        {sequence: 3, kind: 'identity', providerId, detail: {}, bodyBase64: ''},
        {sequence: 4, kind: 'result', providerId, detail: {success: true, replayComplete: true}, bodyBase64: ''}]}
  }
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  const connection = {identity: 'original-account-connection', origin, accountId, enrollmentId, credential: async () => {credentialReads++; return secret}}
  const client = new GatewayClient(origin, enrollmentId, connection.credential)
  const resource = new CloudMailResource('cloud-mail', connection.identity, box, access, profile, true, client)
  t.after(() => resource.close())
  return {box, profile, access, client, resource, connection, revoke: () => {revoked = true}, lose: () => {lose = true}, counts: () => ({posts, reads, credentialReads})}
}

test('installed account mail contributes its own declared Tool and Resource through current account custody', async t => {
  const f = await fixture(t), component = new CloudMailComponent({clock: new SystemClock(), environment: {}, accountConnection: async () => f.connection},
    {id: 'personal-account', version: 1, selection: {package: CloudMailComponent.package, enabled: true, dependencies: {}, configuration: {mailboxes: [], profile: ''}}})
  t.after(() => component.close())
  await component.start()
  const machine = await compose(new MemoryStore(), [], 1); t.after(() => machine.close())
  const bound = component.bind(new ComponentAccess(machine, new SystemClock(), component.id)); t.after(() => bound.close())
  assert.deepEqual(componentCapabilities(CloudMailComponent.package, component.id), ['personal-account.exchange'])
  assert.equal(bound.value.bindings[0]!.id, 'personal-account.exchange'); assert.equal(component.resources[0]!.component, component.id)
  assert.deepEqual(component.resources[0]!.interfaces, [{name: 'berry.mail.sender', version: 2}, {name: 'berry.mail.inbox', version: 2}])
  const sent = await f.resource.send({to: ['recipient@example.test'], subject: 'Original', text: 'Complete body'}, 'original-call', AbortSignal.timeout(5000)) as {accepted: boolean; delivery: string}
  assert.equal(sent.accepted, true, JSON.stringify(sent)); assert.equal(sent.delivery, 'unconfirmed'); assert.equal(f.counts().posts, 1)
  await assert.rejects(f.resource.send({to: ['recipient@example.test'], subject: 'Attachment', text: 'Body', attachments: [{path: 'file'}]}, 'attachment', AbortSignal.timeout(5000)), /without attachments/)
  assert.equal(f.counts().posts, 1)
})
test('uncertain Cloud submission is visible and cannot trigger a second HTTP POST', async t => {
  const f = await fixture(t); f.lose()
  const result = await f.resource.send({to: ['recipient@example.test'], subject: 'Original', text: 'Body'}, 'lost-call', AbortSignal.timeout(5000)) as {accepted: null; operationId: string; meaning: string}
  assert.equal(result.accepted, null); assert.match(result.operationId, /^[a-f0-9-]{36}$/); assert.match(result.meaning, /Do not resend/)
  assert.equal(f.counts().posts, 1)
})

test('mail discovery exposes per-resource capabilities through the original grant scope', async t => {
  const f = await fixture(t), machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const readOnly = new CloudMailResource('cloud-mail', f.connection.identity, {...f.box, id: randomUUID()}, {...f.access, mode: 'read'}, undefined, true, f.client)
  const sendOnly = new CloudMailResource('cloud-mail', f.connection.identity, {...f.box, id: randomUUID()}, {...f.access, mode: 'send'}, f.profile, true, f.client)
  const mail = new Mail(new ComponentAccess(machine, new SystemClock(), 'cloud-mail'), [f.resource, readOnly, sendOnly])
  t.after(async () => {await mail.close(); await readOnly.close(); await sendOnly.close()})
  const call = {id: 'discovery', signal: AbortSignal.timeout(5000)}
  const result = await mail.binding.tool.execute({action: 'addresses'}, call)
  assert.deepEqual(result.content, {mailboxes: [f.resource, readOnly, sendOnly].map(box => ({id: box.id, address: box.configuration.address,
    provider: 'berry-cloud', sending: box.sender ? {maximumRecipients: 10, maximumRecipientsPerField: 10, maximumSubjectCharacters: 998,
      maximumTextBytes: 16384, attachments: null} : null, receiving: box.inbox?.receiving ?? null}))})
  const scoped = mail.scope('mail.readonly', [readOnly.id]) as Extract<Binding, {tool: unknown}>
  const projection = await scoped.tool.execute({action: 'addresses'}, call)
  assert.deepEqual(projection.content, {mailboxes: [{id: readOnly.id, address: readOnly.configuration.address,
    provider: 'berry-cloud', sending: null, receiving: readOnly.receiving}]})
  assert.equal(f.counts().posts, 0); assert.equal(f.counts().reads, 0)
  await assert.rejects(f.resource.send({to: Array(6).fill('to@example.test'), cc: Array(5).fill('cc@example.test'), subject: 'Too many', text: 'Body'}, 'invalid', call.signal), /total recipients/)
  await assert.rejects(f.resource.send({to: ['to@example.test'], subject: 'Too large', text: 'x'.repeat(16385)}, 'invalid', call.signal), /16384/)
  assert.equal(f.counts().posts, 0)
})
test('a composed agent receives original Cloud correspondence once through existing Endpoint and State; revocation blocks subsequent reads', async t => {
  const f = await fixture(t), code = new JavaScript(), clock = new SystemClock(), catalog = new ModelCatalog([])
  const driver: Binding = {id: 'driver', version: '1', definition: {name: 'driver', description: 'Controlled mail composition'},
    step: ({input, state, results}) => state === null ? {state: true, calls: [{target: 'cloud-mail.exchange', args: input!}], consume: []}
      : {state, calls: [], consume: results.map(item => item.id), result: results[0]!.outcome}}
  const machine = await compose(new MemoryStore(), machine => [driver,
    new Mail(new ComponentAccess(machine, clock, 'cloud-mail', ['cloud-mail.exchange']), [f.resource], 'cloud-mail').binding], 1,
    {load: compositionLoader(catalog, ['cloud-mail.exchange'], code)})
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.prepare(buildComposition([{path: 'receiver.md', content: '---\nname: receiver\ndescription: Retain received evidence\nlanguage: javascript\n---\nexport default function(input) { return input }'}], 'receiver'), [])
  const recipient = {root, entry: 'receiver', limits: {calls: 0, steps: 8, concurrency: 1, timeout: 5000}}
  const input = {action: 'receive', mailbox: f.box.id, recipient}
  const invoke = (value: Json) => machine.start('driver', value, ['cloud-mail.exchange'], {calls: 8, steps: 24, concurrency: 1, deadline: Date.now()+5000}).then(id => machine.run(id))
  assert.equal((await invoke(input)).status, 'completed'); assert.equal((await invoke(input)).status, 'completed')
  const received = machine.queries.list({roots: true, limit: 128}).items.filter(item => item.requestId?.startsWith('input:'))
  assert.equal(received.length, 1); assert.equal(f.counts().reads, 1)
  assert.match(JSON.stringify(await machine.value(received[0]!.input!)), /Original incoming bytes/)
  f.revoke(); await assert.rejects(f.resource.read('1', AbortSignal.timeout(5000)))
  assert.match(JSON.stringify(await machine.value(received[0]!.input!)), /Original incoming bytes/, 'Revocation does not erase already admitted machine history')
})
