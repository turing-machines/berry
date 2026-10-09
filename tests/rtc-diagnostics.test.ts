import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {installRTCDiagnostics} from '../evals/journeys/rtc-diagnostics.ts'

function fixture(t: TestContext) {
  const replies: ReturnType<typeof Promise.withResolvers<Map<string, unknown>>>[] = []
  class Peer extends EventTarget {
    connectionState = 'connected'
    iceConnectionState = 'connected'
    iceGatheringState = 'complete'
    closes = 0
    transport = Object.assign(new EventTarget(), {state: 'connected', iceTransport: Object.assign(new EventTarget(), {state: 'connected'})})
    getTransceivers() {return [{sender: {transport: this.transport}, receiver: {transport: this.transport}}]}
    getStats() {const reply = Promise.withResolvers<Map<string, unknown>>(); replies.push(reply); return reply.promise}
    close() {this.closes++; this.connectionState = 'closed'; this.transport.state = 'closed'}
  }
  const browser: any = {RTCPeerConnection: Peer}
  for (const [key, value] of Object.entries({window: browser, RTCPeerConnection: Peer})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true})
    t.after(() => {if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key)})
  }
  installRTCDiagnostics()
  return {browser, replies, peer: new browser.RTCPeerConnection() as Peer, diagnostics: browser.rtcDiagnostics}
}

test('RTC diagnosis retains pre-close DTLS failure and omits credentials, certificate and arbitrary error text', async t => {
  const f = fixture(t)
  f.peer.dispatchEvent(new Event('signalingstatechange'))
  f.peer.addEventListener('connectionstatechange', () => f.peer.close())
  f.peer.connectionState = 'failed'; f.peer.transport.state = 'failed'; f.peer.transport.iceTransport.state = 'disconnected'
  f.peer.dispatchEvent(new Event('connectionstatechange'))
  assert.equal(f.peer.closes, 1)
  for (const reply of f.replies) reply.resolve(new Map([['transport', {type: 'transport', id: 'original', dtlsState: 'closed',
    iceLocalUsernameFragment: 'private-ufrag', certificate: 'private-certificate', unknown: 'private-value'}],
  ['local', {type: 'local-candidate', id: 'local', candidateType: 'relay', url: 'turn:private-password@example.invalid', usernameFragment: 'private-username'}]]))
  await Promise.all(f.replies.map(reply => reply.promise)); await Promise.resolve()
  const observed = f.diagnostics.read()
  const failure = observed.observations.find((item: any) => item.trigger === 'connectionstatechange')
  assert.equal(failure.connection, 'failed')
  assert.deepEqual(failure.transports, [{dtls: 'failed', ice: 'disconnected'}])
  assert.equal(failure.reports[0].dtlsState, 'closed', 'Asynchronous stats cannot overwrite the original synchronous failure')
  assert.equal(observed.peers, 1)
  assert.equal(observed.pending, 0)
  assert.equal(JSON.stringify(observed).includes('private-'), false)
})

test('RTC diagnosis bounds pending reads and retained observations without delaying original closure', async t => {
  const f = fixture(t)
  for (let i = 0; i < 8; i++) void f.diagnostics.snapshot(f.peer, 'periodic')
  assert.equal(f.replies.length, 4)
  f.peer.connectionState = 'failed'; f.peer.transport.state = 'failed'
  f.peer.dispatchEvent(new Event('connectionstatechange'))
  f.peer.close()
  let observed = f.diagnostics.read()
  assert.equal(f.peer.closes, 1)
  assert.equal(observed.observations.at(-1).connection, 'failed')
  assert.equal(observed.observations.at(-1).stats, 'skipped-pending')
  for (let i = 0; i < 300; i++) void f.diagnostics.snapshot(f.peer, 'periodic')
  for (const reply of f.replies) reply.reject(new Error('private-error'))
  await Promise.allSettled(f.replies.map(reply => reply.promise)); await Promise.resolve()
  observed = f.diagnostics.read()
  assert.equal(observed.observations.length, 256)
  assert.equal(observed.overflow, true)
  assert.equal(observed.pending, 0)
  assert.equal(observed.observations[0].stats, 'unavailable')
  assert.equal(JSON.stringify(observed).includes('private-error'), false)
})
