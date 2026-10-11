import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SystemClock} from '../adapters/clock/system.ts'
import {WebRTCAudioResource} from '../components/webrtc/component.ts'
import {WebRTCAudioConnection} from '../components/webrtc/connection.ts'

test('WebRTC opening retains its validated duration across admission', async t => {
  const resource = new WebRTCAudioResource({clock: new SystemClock(), environment: {}}, 'rtc',
    {iceServers: [], relay: false, maxSeconds: 60, maxConnections: 1})
  t.after(() => resource.close())
  const boundary = new Error('Controlled native allocation boundary')
  let observed: number | undefined
  t.mock.method(WebRTCAudioConnection, 'open', async (...[, , seconds]: Parameters<typeof WebRTCAudioConnection.open>) => {
    observed = seconds
    throw boundary
  })
  const configuration = {seconds: 5}
  const opening = resource.start('original', configuration, new AbortController().signal)
  configuration.seconds = 3600
  await assert.rejects(opening, error => error === boundary)
  assert.equal(observed, 5, 'Caller mutation cannot widen the admitted transport lifetime')
})
