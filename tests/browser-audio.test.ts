import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {BrowserAudio} from '../clients/shared/browser-audio.ts'
import type {Api} from '../clients/shared/api.ts'
import type {AudioState} from '../clients/shared/audio.ts'

function fixture(t: TestContext) {
  const input = new EventTarget() as EventTarget & {enabled: boolean; readyState: string; stop(): void}
  Object.assign(input, {enabled: true, readyState: 'live', stop() {input.readyState = 'ended'}})
  const capture = Promise.withResolvers<any>(), observation = Promise.withResolvers<void>()
  const stream = {getTracks: () => [input], getAudioTracks: () => [input]}
  const calls: string[] = [], states: AudioState[] = [], peers: Peer[] = []
  const source = {executionId: 'visible-parent', recordId: 'invitation'}, sources: typeof source[] = []
  let deniedPlayback = false, failedSend = false, deniedClaim = false
  let expiresAt: number | undefined
  class Peer extends EventTarget {
    connectionState = 'new'
    iceGatheringState = 'complete'
    localDescription = {sdp: 'controlled-answer\r\na=candidate:1 1 udp 1 192.0.2.1 50000 typ host\r\n'}
    ontrack: ((event: any) => void) | undefined
    constructor() {super(); peers.push(this)}
    addTrack() {}
    async setRemoteDescription() {this.ontrack?.({track: {kind: 'audio'}})}
    async createAnswer() {return {type: 'answer', sdp: 'controlled-answer'}}
    async setLocalDescription() {}
    getTransceivers() {return [{}]}
    close() {this.connectionState = 'closed'; this.dispatchEvent(new Event('connectionstatechange'))}
  }
  const replacements = {window: new EventTarget(), navigator: {mediaDevices: {getUserMedia() {calls.push('capture'); return capture.promise}}},
    RTCPeerConnection: Peer, MediaStream: class {}, Audio: class {srcObject = null; autoplay = false; async play() {if (deniedPlayback) throw new Error('Denied')}; pause() {}}}
  // Release this use while its browser globals still exist, including when a
  // behavioral assertion fails before the scenario explicitly closes it.
  t.after(async () => {await audio.close()})
  for (const [key, value] of Object.entries(replacements)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {configurable: true, value})
    t.after(() => {if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key)})
  }
  const api = {
    async resource(_name: string, _signal: AbortSignal, command: any) {
      calls.push(command.action)
      sources.push(structuredClone(command.source))
      if (deniedClaim) throw new Error('The original peer is already claimed')
      if (command.action === 'claim') return {executionId: 'original-parent', call: 'original-source', deadline: Date.now() + 30000, ice: {iceServers: [], iceTransportPolicy: 'all', expiresAt}}
      if (command.action === 'offer') return {type: 'offer', sdp: 'controlled-offer'}
      return {status: 'accepted'}
    },
    async send(id: string, message: any) {assert.equal(id, 'original-parent'); calls.push(message.content.type); if (failedSend) throw new Error('Network unavailable')},
    async *subscribe(_call: string, _after: number, signal: AbortSignal) {
      const abort = () => observation.resolve()
      signal.addEventListener('abort', abort, {once: true})
      try {await observation.promise; if (!signal.aborted) throw new Error('Observation lost'); yield* []}
      finally {signal.removeEventListener('abort', abort)}
    },
  } as unknown as Api
  const audio = new BrowserAudio(api, source, value => states.push(value))
  return {audio, input, capture, stream, calls, states, peers, observation, source, sources,
    denyPlayback: () => {deniedPlayback = true}, failSend: () => {failedSend = true}, denyClaim: () => {deniedClaim = true},
    expireCredentials: () => {expiresAt = Date.now() - 1}}
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) await delay(1)
  assert.ok(predicate())
}

test('audio captures its original invitation across the microphone permission boundary', async t => {
  const f = fixture(t), starting = f.audio.start()
  await until(() => f.calls.includes('capture'))
  f.source.executionId = 'different-parent'; f.source.recordId = 'different-invitation'
  f.capture.resolve(f.stream)
  await until(() => f.calls.includes('answer'))
  const peer = f.peers[0]!
  peer.connectionState = 'connected'; peer.dispatchEvent(new Event('connectionstatechange'))
  await starting
  assert.deepEqual(f.sources, Array.from({length: 3}, () => ({executionId: 'visible-parent', recordId: 'invitation'})))
})

test('audio observations cannot fabricate transport state or disable the mute operation', async t => {
  const f = fixture(t)
  Reflect.set(f.audio.state, 'phase', 'connected')
  assert.equal(f.audio.state.phase, 'starting')
  f.capture.resolve(f.stream)
  const starting = f.audio.start()
  await until(() => f.calls.includes('answer'))
  const peer = f.peers[0]!
  peer.connectionState = 'connected'; peer.dispatchEvent(new Event('connectionstatechange'))
  await starting
  Reflect.set(f.states.at(-1)!, 'phase', 'ended')
  f.audio.mute(true)
  assert.equal(f.input.enabled, false)
  assert.equal(f.audio.state.phase, 'connected')
})

test('closing during permission stops a late stream and never negotiates or reports connected', async t => {
  const f = fixture(t), starting = f.audio.start()
  await until(() => f.calls.includes('capture'))
  await f.audio.close(); await starting
  f.capture.resolve(f.stream); await delay(1)
  assert.equal(f.input.readyState, 'ended')
  assert.deepEqual(f.calls, ['claim', 'capture', 'close'])
  await assert.rejects(f.audio.start(), /cannot be reopened/)
  assert.equal(f.audio.state.remote, 'admitted')
})

test('connected requires actual transport state; mute, page exit and unconfirmed end preserve distinct facts', async t => {
  const f = fixture(t); f.capture.resolve(f.stream)
  const starting = f.audio.start()
  await until(() => f.calls.includes('answer'))
  assert.equal(f.calls.includes('connected'), false)
  const peer = f.peers[0]!
  peer.connectionState = 'connected'; peer.dispatchEvent(new Event('connectionstatechange'))
  await starting
  assert.equal(f.audio.state.phase, 'connected')
  f.audio.mute(true); assert.equal(f.input.enabled, false); assert.equal(f.input.readyState, 'live')
  f.audio.mute(false); assert.equal(f.input.enabled, true)
  f.failSend()
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(f.input.readyState, 'ended', 'Local release must precede a remote receipt')
  assert.equal(peer.connectionState, 'closed')
  await f.audio.close()
  assert.equal(f.audio.state.remote, 'unconfirmed')
  assert.equal(f.calls.filter(value => value === 'close').length, 1)
  assert.equal(f.calls.filter(value => value === 'capture').length, 1)
})

test('machine observation loss ends a pending permission request without reacquiring devices', async t => {
  const f = fixture(t), starting = f.audio.start()
  await until(() => f.calls.includes('capture'))
  f.observation.reject(new Error('Disconnected'))
  await starting
  f.capture.resolve(f.stream); await delay(1)
  assert.equal(f.input.readyState, 'ended')
  assert.equal(f.audio.state.phase, 'ended')
  assert.deepEqual(f.calls, ['claim', 'capture', 'close'])
})

test('blocked playback releases capture without starting model input', async t => {
  const f = fixture(t); f.denyPlayback(); f.capture.resolve(f.stream)
  await f.audio.start()
  assert.equal(f.input.readyState, 'ended')
  assert.equal(f.audio.state.phase, 'ended')
  assert.equal(f.calls.includes('connected'), false)
})

test('a refused peer claim neither opens a microphone nor closes another participant', async t => {
  const f = fixture(t); f.denyClaim()
  await f.audio.start()
  assert.deepEqual(f.calls, ['claim'])
  assert.equal(f.audio.state.remote, 'not-requested')
})

test('expired issued credentials release the claimed original use before microphone permission', async t => {
  const f = fixture(t); f.expireCredentials()
  await f.audio.start()
  assert.deepEqual(f.calls, ['claim', 'close'])
  assert.equal(f.peers.length, 0)
  assert.equal(f.audio.state.remote, 'admitted')
})

test('transient ICE loss keeps one original peer while repeated loss cannot extend the five-second bound', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const f = fixture(t); f.capture.resolve(f.stream)
  const starting = f.audio.start()
  for (let index = 0; index < 50 && !f.calls.includes('answer'); index++) await Promise.resolve()
  assert.ok(f.calls.includes('answer'))
  const peer = f.peers[0]!, change = (state: string) => {peer.connectionState = state; peer.dispatchEvent(new Event('connectionstatechange'))}
  change('connected'); await starting
  f.audio.mute(true)
  change('disconnected'); t.mock.timers.tick(4000)
  assert.equal(f.audio.state.phase, 'connected'); assert.equal(f.input.readyState, 'live')
  change('connected'); t.mock.timers.tick(5000)
  assert.equal(f.input.enabled, false, 'Transport recovery must preserve the user\'s mute choice')
  assert.equal(f.audio.state.message, 'Audio connected.')
  change('disconnected'); t.mock.timers.tick(4000); change('disconnected'); t.mock.timers.tick(1000)
  assert.equal(f.audio.state.phase, 'ended'); assert.equal(f.input.readyState, 'ended')
  await f.audio.close()
  assert.deepEqual(f.calls, ['claim', 'capture', 'offer', 'answer', 'connected', 'close'])
  assert.equal(f.peers.length, 1)
})

test('terminal failure and explicit close release immediately during ICE grace and fence late recovery', async t => {
  for (const terminal of ['failed', 'close']) {
    const f = fixture(t); f.capture.resolve(f.stream)
    const starting = f.audio.start()
    await until(() => f.calls.includes('answer'))
    const peer = f.peers[0]!, change = (state: string) => {peer.connectionState = state; peer.dispatchEvent(new Event('connectionstatechange'))}
    change('connected'); await starting
    change('disconnected')
    if (terminal === 'close') await f.audio.close(); else change('failed')
    assert.equal(f.input.readyState, 'ended')
    change('connected')
    assert.equal(f.audio.state.phase, 'ended')
    assert.equal(f.calls.filter(value => value === 'capture').length, 1)
    await f.audio.close()
  }
})

test('a delayed recovery event cannot outrun an expired monotonic ICE deadline', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const f = fixture(t); f.capture.resolve(f.stream)
  const starting = f.audio.start()
  for (let index = 0; index < 50 && !f.calls.includes('answer'); index++) await Promise.resolve()
  assert.ok(f.calls.includes('answer'))
  const peer = f.peers[0]!, change = (state: string) => {peer.connectionState = state; peer.dispatchEvent(new Event('connectionstatechange'))}
  change('connected'); await starting
  change('disconnected')
  // The clock advances while the timer callback remains delayed by the host.
  now += 5000
  change('connected')
  assert.equal(f.audio.state.phase, 'ended'); assert.equal(f.input.readyState, 'ended')
  assert.match(f.audio.state.message, /after its five-second allowance/)
  await f.audio.close()
  assert.deepEqual(f.calls, ['claim', 'capture', 'offer', 'answer', 'connected', 'close'])
})
