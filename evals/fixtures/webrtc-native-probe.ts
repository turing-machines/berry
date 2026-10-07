import {createRequire} from 'node:module'
import assert from 'node:assert/strict'

// Credential-free native initialization diagnostic, never a shipped media path.
let peer: any, track: any, stage = 'load'
try {
  const rtc = createRequire(import.meta.url)('@roamhq/wrtc')
  stage = 'peer'; peer = new rtc.RTCPeerConnection({iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require'})
  stage = 'source'; const source = new rtc.nonstandard.RTCAudioSource()
  stage = 'track'; track = source.createTrack()
  stage = 'transceiver'; const transceiver = peer.addTransceiver(track, {direction: 'sendrecv'})
  stage = 'capabilities'; const sender = rtc.RTCRtpSender.getCapabilities('audio').codecs
  // The very first observation is the regression witness. A second query may
  // not replace it or supply the preferences used below.
  assert.ok(sender.every((codec: any) => Number.isSafeInteger(codec.clockRate) && codec.clockRate > 0), JSON.stringify(sender))
  const opus = sender.filter((codec: any) => codec.mimeType.toLowerCase() === 'audio/opus')
  assert.equal(opus.length, 1)
  assert.equal(opus[0].clockRate, 48000)
  const codecs = rtc.RTCRtpReceiver.getCapabilities('audio').codecs
  stage = 'codec-preferences'; transceiver.setCodecPreferences(opus)
  console.log(JSON.stringify({stage: 'ready', sender, receiver: codecs}))
} catch (error) {console.log(JSON.stringify({stage, error: String(error)}))}
finally {track?.stop(); peer?.close(); process.exit(0)}
