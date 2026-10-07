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

const native = {iceServers: [], relay: false, maxSeconds: 60, maxConnections: 2}
const client = {iceServers: [{url: 'turn:relay.example.invalid:3478?transport=udp', secret: 'issuer'}], relay: true, ttlSeconds: 120}
const issuer = 'controlled-turn-rest-issuer-secret-32-bytes'
function component(host: ComponentHost, configuration: Json = {...native, client}) {
  return new WebRTCAudioComponent(host, {id: 'rtc', version: 1, selection: {package: WebRTCAudioComponent.package,
    enabled: true, dependencies: {}, configuration}})
}

test('unconfigured client ICE preserves the predecessor Target except the qualified Windows native version', async () => {
  const owner = new WebRTCAudioComponent({clock: new SystemClock(), environment: {}}, {id: 'rtc', version: 1,
    selection: {package: WebRTCAudioComponent.package, enabled: true, dependencies: {}, configuration: native}})
  const captured = JSON.parse(await readFile(new URL('./fixtures/webrtc-task-v3.json', import.meta.url), 'utf8'))
  const current = targetOf(realtimeAudioBinding(owner.resource))
  if (process.platform === 'win32') {
    assert.notEqual(current.version, captured.version, 'The corrected native implementation must not alias the defective predecessor')
    assert.deepEqual({...current, version: captured.version}, captured)
  } else assert.deepEqual(current, captured)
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
