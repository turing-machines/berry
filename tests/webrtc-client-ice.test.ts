import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac, randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {WebRTCAudioComponent} from '../components/webrtc/component.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {realtimeAudioBinding} from '../machine/realtime-audio.ts'
import {targetOf} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import type {ComponentHost} from '../components/host.ts'
import {nativeIce} from '../components/webrtc/ice.ts'
import {address} from '../machine/memory/value.ts'

const native = {iceServers: [], relay: false, maxSeconds: 60, maxConnections: 2}
const client = {iceServers: [{url: 'turn:relay.example.invalid:3478?transport=udp', secret: 'issuer'}], relay: true, ttlSeconds: 120}
const issuer = 'controlled-turn-rest-issuer-secret-32-bytes'
function component(host: ComponentHost, configuration: Json = {...native, client}) {
  return new WebRTCAudioComponent(host, {id: 'rtc', version: 1, selection: {package: WebRTCAudioComponent.package,
    enabled: true, dependencies: {}, configuration}})
}

test('managed relay captures exact account policy, issues once and releases only ephemeral client credentials', async t => {
  const enrollmentId = randomUUID(), accountId = randomUUID(), clock = new SystemClock()
  let identity = 'controlled-account-a', issues = 0
  const revision = address('controlled-relay-policy'), credential = 'a'.repeat(43)
  const account = () => ({identity, origin: 'https://cloud.example', accountId, enrollmentId, credential: async () => credential})
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://cloud.example/api/services/media/v1/relay')
    assert.equal((init.headers as Record<string, string>).authorization, 'Bearer ' + credential)
    if (init.method === 'GET') return Response.json({contract: 'berry-cloud-turn-discovery-v1', enrollmentId, accountId,
      profiles: [{profile: 'berry-cloud-turn-v1', revision, service: 'relay', meter: address('issuance-meter'),
        maxSeconds: 1860, expiresAt: new Date(Date.now() + 600000).toISOString()}]})
    issues++
    const input = JSON.parse(init.body as string), expiry = Math.ceil(Date.now() / 1000) + Number(input.seconds) + 30
    const configuration = {iceTransportPolicy: 'relay', iceServers: [{urls: 'turn:127.0.0.1:3478?transport=udp',
      username: `${expiry}:${'b'.repeat(43)}`, credential: 'c'.repeat(27) + '='}]}
    return Response.json({contract: 'berry-cloud-turn-v1', enrollmentId, id: input.id, expiresAt: new Date(expiry * 1000).toISOString(),
      native: configuration, client: configuration})
  })
  const host = {clock, environment: {}, accountConnection: async () => account()}
  const owner = component(host, {...native, managedRelay: {serviceRevision: ''}})
  t.after(() => owner.close())
  await owner.start()
  const original = owner.resource.identity, signal = AbortSignal.timeout(10000)
  const connection = await owner.resource.start('managed', {seconds: 5}, signal)
  assert.equal(issues, 1)
  const peer = await connection.claimPeer(randomUUID(), signal)
  assert.equal(peer.iceTransportPolicy, 'relay')
  const retained = JSON.stringify(connection.read())
  assert.ok(retained.includes(revision)); assert.ok(retained.includes(enrollmentId))
  assert.ok(!retained.includes(credential)); assert.ok(!retained.includes(peer.iceServers[0]!.credential!))
  await assert.rejects(connection.claimPeer(randomUUID(), signal), /claimed/)
  identity = 'controlled-account-b'
  await assert.rejects(owner.resource.start('changed', {seconds: 5}, signal), /original Berry account/)
  assert.equal(issues, 1)
  const replacement = component(host, {...native, managedRelay: {serviceRevision: ''}})
  t.after(() => replacement.close()); await replacement.start()
  assert.notEqual(replacement.resource.identity, original)
})

test('managed relay rejects manual ICE fallback and late activation after close', async t => {
  const host = {clock: new SystemClock(), environment: {}}
  assert.throws(() => component(host, {...native, client, managedRelay: {serviceRevision: ''}}), /cannot combine/)
  const pending = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', async () => pending.promise)
  const account = {identity: 'account', origin: 'https://cloud.example', accountId: randomUUID(), enrollmentId: randomUUID(), credential: async () => 'a'.repeat(43)}
  const owner = component({...host, accountConnection: async () => account}, {...native, managedRelay: {serviceRevision: ''}})
  const starting = Promise.resolve(owner.start()); void starting.catch(() => {})
  const closing = owner.close()
  pending.resolve(Response.json({contract: 'berry-cloud-turn-discovery-v1', enrollmentId: account.enrollmentId, accountId: account.accountId, profiles: []}))
  await assert.rejects(starting, /abort/i); await closing
  assert.throws(() => owner.resource, /activate/)
})

test('flow-controlled playout preserves the predecessor schema while changing its implementation Target', async () => {
  const owner = new WebRTCAudioComponent({clock: new SystemClock(), environment: {}}, {id: 'rtc', version: 1,
    selection: {package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: native}})
  const captured = JSON.parse(await readFile(new URL('./fixtures/webrtc-task-v3.json', import.meta.url), 'utf8'))
  const current = targetOf(realtimeAudioBinding(owner.resource))
  assert.notEqual(current.version, captured.version, 'The output implementation must not alias the timer-paced predecessor')
  assert.deepEqual({...current, version: captured.version}, captured)
  assert.notEqual(component({clock: new SystemClock(), environment: {}}).resource.identity, owner.resource.identity)
})

test('long task audio is an explicit installation selection with a distinct complete Target', () => {
  const host = {clock: new SystemClock(), environment: {}}
  const ordinary = component(host, {...native, maxSeconds: 1860})
  const extended = component(host, {...native, maxSeconds: 1860, taskMaxSeconds: 1860})
  const before = targetOf(realtimeAudioBinding(ordinary.resource)), after = targetOf(realtimeAudioBinding(extended.resource))
  assert.equal(before.definition.input!.properties!.seconds!.maximum, 300)
  assert.equal(after.definition.input!.properties!.seconds!.maximum, 1860)
  assert.notEqual(after.version, before.version)
  for (const taskMaxSeconds of [0, 1861, 60.5]) assert.throws(() => component(host, {...native, maxSeconds: 3600, taskMaxSeconds}))
  assert.throws(() => component(host, {...native, taskMaxSeconds: 61}), /installed transport lifetime/)
})

test('one peer claim derives bounded TURN REST credentials with a separate destination and no retained key', async t => {
  const clock = new SystemClock(), reads: string[] = []
  const owner = component({clock, environment: {}, secrets: {version: 'evaluation', use: async (name, destination) => {
    reads.push(name + '/' + destination); return {value: issuer, version: 'original'}
  }}})
  t.after(() => owner.close())
  const signal = AbortSignal.timeout(8000), connection = await owner.resource.start('call', {seconds: 10}, signal)
  assert.equal(reads.length, 0, 'Native opening cannot delegate its credentials to a browser')
  const before = clock.now(), ice = await connection.claimPeer(randomUUID(), signal)
  assert.deepEqual(reads, ['issuer/webrtc-client:rtc'])
  assert.equal(ice.iceTransportPolicy, 'relay')
  assert.ok(ice.expiresAt! > before && ice.expiresAt! <= before + 40000)
  const credential = ice.iceServers[0]!
  assert.equal(credential.username!.split(':')[0], String(ice.expiresAt! / 1000))
  assert.equal(credential.credential, createHmac('sha1', issuer).update(credential.username!).digest('base64'))
  assert.doesNotMatch(JSON.stringify(ice), /controlled-turn-rest-issuer|call/)
  assert.doesNotMatch(JSON.stringify(connection.result()), new RegExp(credential.credential!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  await assert.rejects(connection.claimPeer(randomUUID(), signal), /already claimed/)
  assert.equal(reads.length, 1)
})

test('pending custody does not allow a second claim and close fences late credential publication', async t => {
  const key = Promise.withResolvers<{value: string; version: string}>()
  let reads = 0
  const owner = component({clock: new SystemClock(), environment: {}, secrets: {version: 'evaluation', use: () => {reads++; return key.promise}}})
  t.after(() => owner.close())
  const signal = AbortSignal.timeout(8000), connection = await owner.resource.start('call', {seconds: 10}, signal)
  const claim = connection.claimPeer(randomUUID(), signal); void claim.catch(() => {})
  await assert.rejects(connection.claimPeer(randomUUID(), signal), /already claimed/)
  await connection.close()
  key.resolve({value: issuer, version: 'original'})
  await assert.rejects(claim, /authorization failed/)
  assert.equal(reads, 1)
  assert.equal((connection.result() as any).release, 'confirmed')
})

test('revoked or insufficient issuance authority closes the original use without reusing native grants', async t => {
  const destinations: string[] = []
  const owner = component({clock: new SystemClock(), environment: {}, secrets: {version: 'evaluation', use: async (_name, destination) => {
    destinations.push(destination); throw new Error('A private custody diagnostic')
  }}})
  t.after(() => owner.close())
  const signal = AbortSignal.timeout(8000), connection = await owner.resource.start('call', {seconds: 10}, signal)
  await assert.rejects(connection.claimPeer(randomUUID(), signal), error => {
    assert.doesNotMatch(String(error), /private custody/); return /authorization failed/.test(String(error))
  })
  assert.deepEqual(destinations, ['webrtc-client:rtc'])
  assert.equal((connection.result() as any).release, 'confirmed')
})

test('invalid relay credentials and endpoints are rejected before opening native media', () => {
  const host = {clock: new SystemClock(), environment: {}}
  for (const iceServers of [[{url: 'turn:user:key@relay.example.invalid', secret: 'issuer'}],
    [{url: 'turn:relay.example.invalid:65536', secret: 'issuer'}], [{url: 'turns:relay.example.invalid?transport=udp', secret: 'issuer'}],
    [{url: 'turn:relay.example.invalid'}], [{url: 'stun:relay.example.invalid', secret: 'issuer'}], [{url: 'stun:relay.example.invalid'}]])
    assert.throws(() => component(host, {...native, client: {...client, iceServers}}), /ICE endpoints|explicit TURN/)
})

test('native TURN issuance uses a separate grant and fresh bounded credentials for each opening', async () => {
  const clock = new SystemClock(), reads: string[] = []
  const host: ComponentHost = {clock, environment: {}, secrets: {version: 'test', use: async (name, destination) => {
    reads.push(name + '/' + destination); return {value: issuer, version: 'original'}
  }}}
  const servers = [{url: 'turn:relay.example.invalid:3478?transport=tcp', issuer: 'native-issuer'}]
  const before = clock.now(), first = await nativeIce(host, 'rtc', servers, 1860, new AbortController().signal)
  const second = await nativeIce(host, 'rtc', servers, 1860, new AbortController().signal)
  assert.deepEqual(reads, ['native-issuer/webrtc-issuer:rtc', 'native-issuer/webrtc-issuer:rtc'])
  assert.ok(first.deadline >= before + 1860000 && first.deadline <= clock.now() + 1860000)
  const value = first.iceServers[0]!
  assert.equal(Number(value.username!.split(':')[0]), Math.floor((first.deadline + 30000) / 1000))
  assert.equal(value.credential, createHmac('sha1', issuer).update(value.username!).digest('base64'))
  assert.notEqual(value.username, second.iceServers[0]!.username)
  assert.doesNotMatch(JSON.stringify(first), /controlled-turn-rest-issuer|native-issuer/)
  assert.notEqual(component(host, {...native, iceServers: servers}).resource.identity,
    component(host, {...native, iceServers: [{url: servers[0]!.url, username: 'fixed', secret: 'native-issuer'}]}).resource.identity)
})

test('native TURN rejects mixed credential modes and never widens password or client authority', async () => {
  const host = {clock: new SystemClock(), environment: {}}
  const url = 'turn:relay.example.invalid:3478?transport=tcp'
  for (const server of [{url, issuer: ''}, {url, issuer: 'key', username: 'name'}, {url, issuer: 'key', secret: 'key'},
    {url, issuer: 'key', username: 'name', secret: 'key'}, {url: 'stun:relay.example.invalid', issuer: 'key'}])
    assert.throws(() => component(host, {...native, iceServers: [server]}), /ICE endpoints/)
  const destinations: string[] = []
  await assert.rejects(nativeIce({...host, secrets: {version: 'test', use: async (_, destination) => {
    destinations.push(destination); throw new Error('Issuer grant is absent')
  }}}, 'rtc', [{url, issuer: 'key'}], 60, new AbortController().signal), /grant is absent/)
  assert.deepEqual(destinations, ['webrtc-issuer:rtc'])
})

test('cancellation fences delayed native issuer resolution before credential publication', async () => {
  const pending = Promise.withResolvers<{value: string; version: string}>(), stop = new AbortController()
  const opened = nativeIce({clock: new SystemClock(), environment: {}, secrets: {version: 'test', use: () => pending.promise}},
    'rtc', [{url: 'turn:relay.example.invalid', issuer: 'key'}], 60, stop.signal)
  stop.abort(); pending.resolve({value: issuer, version: 'original'})
  await assert.rejects(opened, {name: 'AbortError'})
})
