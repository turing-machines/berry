// A disposable native process. The scenario owns its lifetime and joins exit.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {gatherIce} from '../../adapters/webrtc/gathering.ts'

const input = JSON.parse(readFileSync(0, 'utf8')) as {
  sdk: string; binary: string; sha256: string; iceServers: RTCIceServer[]
}
const require = createRequire(import.meta.url)
const binary = resolve(input.binary)
if (createHash('sha256').update(readFileSync(binary)).digest('hex') !== input.sha256)
  throw new Error('The native candidate changed before loading')
const rtc: {RTCPeerConnection: typeof RTCPeerConnection; RTCRtpSender: typeof RTCRtpSender} = require(input.sdk)
const loaded = Object.keys(require.cache).filter(path => path.endsWith('.node'))
if (loaded.length !== 1 || loaded[0] !== binary) throw new Error('The SDK did not load the exact native candidate')
const sender = rtc.RTCRtpSender.getCapabilities('audio')?.codecs
const peer = new rtc.RTCPeerConnection({iceServers: input.iceServers, iceTransportPolicy: 'relay', bundlePolicy: 'max-bundle'})
const events: {code: number; url: string}[] = []
let overflow = false
peer.addEventListener('icecandidateerror', event => {
  if (events.length >= 32) overflow = true
  else events.push({code: event.errorCode, url: event.url})
})
let offerCreated = false, candidates: unknown[] = [], gathering: string = '', bounded = false, noCandidates = false
try {
  peer.addTransceiver('audio', {direction: 'sendrecv'})
  await peer.setLocalDescription(await peer.createOffer())
  offerCreated = true
  try {
    const result = await gatherIce(peer, new AbortController().signal, AbortSignal.timeout(10000))
    gathering = result.gathering; bounded = result.bounded
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'No ICE candidate was obtained within the original gathering allowance') throw error
    noCandidates = true; gathering = peer.iceGatheringState; bounded = gathering !== 'complete'
  }
  const stats = await peer.getStats()
  candidates = [...stats.values()].filter(value => value.type === 'local-candidate').map(value => ({
    type: value.candidateType, address: value.ip ?? value.address, protocol: value.protocol,
    relayProtocol: value.relayProtocol ?? null,
  }))
} finally {peer.close()}
const report = {sha256: input.sha256, loaded, sender, offerCreated, candidates, gathering, bounded, noCandidates,
  events, overflow, closed: peer.connectionState === 'closed'}
// Match the component's native process boundary: close is observed separately
// from process exit; native global teardown cannot unwind the evaluator.
process.stdout.write(JSON.stringify(report) + '\n', () => process.exit(0))
