import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

assert.equal(process.platform, 'darwin')
const root = resolve(process.argv[2])
const receipt = JSON.parse(readFileSync(join(root, 'build-receipt.json'), 'utf8'))
assert.equal(receipt.inputs.arch, process.arch)
assert.equal(receipt.acceptedForRuntime, false)
const binary = join(root, `addon/build-darwin-${process.arch}/wrtc.node`)
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')
assert.equal(digest(binary), receipt.binary.sha256)
assert.equal(digest(receipt.binary.path), receipt.binary.sha256)
const require = createRequire(import.meta.url)
const rtc = require(join(root, 'addon/lib/index.js'))
assert.deepEqual(Object.keys(require.cache).filter(path => path.endsWith('.node')), [binary])
assert.ok(rtc.RTCRtpSender.getCapabilities('audio').codecs.some(codec => codec.mimeType.toLowerCase() === 'audio/opus'))
const deadline = Date.now() + 45000
const timer = setTimeout(() => {
  console.error('Native media exceeded its original deadline')
  process.exit(1)
}, 45000)
const wait = async condition => {
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Native media exceeded its original deadline')
    await delay(10)
  }
}
const sender = new rtc.RTCPeerConnection({iceServers: []})
const receiver = new rtc.RTCPeerConnection({iceServers: []})
const source = new rtc.nonstandard.RTCAudioSource()
const track = source.createTrack()
let sink, frames = 0, nonzeroSamples = 0, sent = 0
receiver.ontrack = event => {
  sink = new rtc.nonstandard.RTCAudioSink(event.track)
  sink.ondata = frame => {
    frames++
    nonzeroSamples += frame.samples.reduce((sum, sample) => sum + (Math.abs(sample) > 100 ? 1 : 0), 0)
  }
}
try {
  sender.addTrack(track)
  await sender.setLocalDescription(await sender.createOffer())
  await wait(() => sender.iceGatheringState === 'complete')
  await receiver.setRemoteDescription(sender.localDescription)
  await receiver.setLocalDescription(await receiver.createAnswer())
  await wait(() => receiver.iceGatheringState === 'complete')
  await sender.setRemoteDescription(receiver.localDescription)
  await wait(() => sender.connectionState === 'connected' && receiver.connectionState === 'connected')
  const samples = new Int16Array(480)
  for (let frame = 0; frame < 300; frame++) {
    for (let index = 0; index < samples.length; index++)
      samples[index] = Math.round(12000 * Math.sin(2 * Math.PI * 440 * (frame * 480 + index) / 48000))
    source.onData({samples, sampleRate: 48000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 480})
    sent++
    await delay(10)
  }
  await wait(() => frames >= 10 && nonzeroSamples > 4800)
} finally {
  sink?.stop()
  track.stop()
  sender.close()
  receiver.close()
  clearTimeout(timer)
}
assert.equal(sender.connectionState, 'closed')
assert.equal(receiver.connectionState, 'closed')
assert.equal(digest(binary), receipt.binary.sha256)
writeFileSync(join(root, 'smoke.json'), JSON.stringify({platform: process.platform, arch: process.arch,
  node: process.version, sha256: receipt.binary.sha256, sent, frames, nonzeroSamples,
  closed: true, scope: 'Native SDK loading, local Opus RTP and synthetic PCM reception; no physical audio or TURN TLS',
  acceptedForRuntime: false}) + '\n', {flag: 'wx'})
process.stdout.write('Native candidate loading and synthetic media passed\n', () => process.exit(0))
