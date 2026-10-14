// The optional native addon is loaded only in this disposable process. A crash,
// slow native callback or incompatible binary cannot unwind the machine host.
import {createRequire} from 'node:module'
import {limits, monotonic, type WorkerInput, type WorkerOutput, type Observation} from './protocol.ts'
import {nativeImplementation, verifyWebRTCNative} from './native.ts'
import {gatherIce} from '../../adapters/webrtc/gathering.ts'

// The published addon declarations re-export undeclared browser globals. Keep
// the narrow native ABI here instead of weakening the machine's type checking.
type AudioData = {samples: Int16Array; sampleRate: number; channelCount: number; numberOfFrames: number; bitsPerSample: number}
type AudioSink = {stop(): void; ondata: ((data: AudioData) => void) | null}
type AudioSource = {createTrack(): MediaStreamTrack; onData(data: Omit<AudioData, 'bitsPerSample'>): void}
verifyWebRTCNative()
if (process.argv[2] !== nativeImplementation()) throw new Error('The native WebRTC worker does not match its original host identity')
const rtc: {RTCPeerConnection: typeof RTCPeerConnection; RTCRtpSender: typeof RTCRtpSender;
  nonstandard: {RTCAudioSource: new() => AudioSource; RTCAudioSink: new(track: MediaStreamTrack) => AudioSink}} = createRequire(import.meta.url)('@roamhq/wrtc')
let peer: RTCPeerConnection | undefined, track: MediaStreamTrack | undefined
let source: AudioSource | undefined
let sink: AudioSink | undefined
let transceiver: RTCRtpTransceiver | undefined
let closing = false, initialized = false, negotiation = false, offered = false, answered = false
let credits: number = limits.receiveFrames
let sequence = 0, epoch = 0, position = 0, format = ''
let lastPulse = monotonic(), previousTick = monotonic(), statsPending = false, collecting = false
const queue: Extract<WorkerInput, {op: 'write'}>[] = []
const timers: ReturnType<typeof setInterval>[] = []
let outputTimer: ReturnType<typeof setTimeout> | undefined
const observation: Observation = {connection: 'new', ice: 'new', offeredIce: null, connectedAt: null, mid: null, generation: 0, queuedOutput: 0, rtp: {}, rtpObservedAt: null,
  counters: {receivedFrames: 0, receivedSamples: 0, droppedReceiveFrames: 0, droppedReceiveSamples: 0,
    submittedFrames: 0, discardedOutputFrames: 0, failedOutputFrames: 0, silenceFrames: 0, lateTicks: 0, missedOutputTicks: 0}}
const lifetime = new AbortController()
function send(message: WorkerOutput) {
  if (process.connected) process.send!(message, error => {if (error) shutdown('ipc-failed')})
}
function release(count: number) {if (count) send({op: 'released', count})}
function discard() {
  const count = queue.length
  queue.length = 0
  observation.counters.discardedOutputFrames += count
  release(count)
}
function snapshot(): Observation {
  return {...observation, queuedOutput: queue.length, counters: {...observation.counters}, rtp: {...observation.rtp}}
}
function shutdown(reason: string) {
  if (closing) return
  closing = true; lifetime.abort()
  for (const timer of timers) clearInterval(timer)
  clearTimeout(outputTimer)
  discard()
  try {sink?.stop(); track?.stop(); peer?.close()} catch {reason = 'native-close-failed'}
  observation.connection = 'closed'
  // The parent confirms process exit separately. A missing final report must
  // never be replaced by the most recent periodic observation.
  if (process.connected) process.send!({op: 'terminal', reason, value: snapshot()} satisfies WorkerOutput, () => process.exit(0))
  else process.exit(0)
  setTimeout(() => process.exit(1), 1000).unref()
}
async function stats() {
  if (closing || collecting || statsPending) return
  collecting = true
  try {
    const report = await peer!.getStats()
    if (closing) return
    const values: Record<string, number> = {}
    report.forEach(item => {
      if (!['inbound-rtp', 'outbound-rtp'].includes(item.type) || item.kind !== 'audio' && item.mediaType !== 'audio') return
      for (const key of ['packetsReceived', 'packetsLost', 'bytesReceived', 'jitter', 'concealedSamples', 'totalSamplesReceived', 'packetsSent', 'bytesSent']) {
        if (typeof item[key] === 'number' && Number.isFinite(item[key])) values[item.type + '.' + key] = item[key]
      }
    })
    observation.rtp = values
    observation.rtpObservedAt = monotonic()
    statsPending = true; send({op: 'stats', value: snapshot()})
  } catch {shutdown('native-stats-failed')} finally {collecting = false}
}
function init(message: Extract<WorkerInput, {op: 'init'}>) {
  if (initialized) throw new Error('Already initialized')
  initialized = true
  peer = new rtc.RTCPeerConnection({iceServers: [...message.iceServers], iceTransportPolicy: message.relay ? 'relay' : 'all',
    bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require'})
  source = new rtc.nonstandard.RTCAudioSource(); track = source.createTrack()
  transceiver = peer.addTransceiver(track, {direction: 'sendrecv'})
  const opus = rtc.RTCRtpSender.getCapabilities('audio')!.codecs.filter(codec => codec.mimeType.toLowerCase() === 'audio/opus')
  if (!opus.length) throw new Error('Opus is unavailable')
  transceiver.setCodecPreferences(opus)
  peer.onconnectionstatechange = () => {
    observation.connection = peer!.connectionState
    if (peer!.connectionState === 'connected') observation.connectedAt ??= monotonic()
    if (peer!.connectionState === 'failed') shutdown('connection-failed')
  }
  peer.oniceconnectionstatechange = () => {observation.ice = peer!.iceConnectionState}
  peer.ontrack = event => {
    if (sink || event.track.kind !== 'audio' || event.track !== transceiver!.receiver.track) {shutdown('unexpected-track'); return}
    sink = new rtc.nonstandard.RTCAudioSink(event.track)
    sink.ondata = ({samples, sampleRate, channelCount, numberOfFrames, bitsPerSample}: {
      samples: Int16Array; sampleRate: number; channelCount: number; numberOfFrames: number; bitsPerSample: number
    }) => {
      if (closing) return
      if (!(samples instanceof Int16Array) || bitsPerSample !== 16 || ![8000, 16000, 32000, 44100, 48000].includes(sampleRate)
        || ![1, 2].includes(channelCount) || numberOfFrames !== sampleRate / 100 || samples.length !== numberOfFrames * channelCount) {
        shutdown('unsupported-decoded-format'); return
      }
      const next = sampleRate + ':' + channelCount
      if (format !== next) {format = next; epoch++; position = 0}
      const frame = {track: 'audio' as const, sequence: sequence++, epoch, position, receivedAt: monotonic(),
        format: {encoding: 'pcm_s16le' as const, sampleRate, channels: channelCount}, samples}
      position += numberOfFrames
      observation.counters.receivedFrames++; observation.counters.receivedSamples += numberOfFrames
      if (!credits) {observation.counters.droppedReceiveFrames++; observation.counters.droppedReceiveSamples += numberOfFrames; return}
      credits--; send({op: 'frame', frame})
    }
  }
  const deadline = monotonic() + message.seconds * 1000
  let nextOutput = monotonic() + 10
  const output = () => {
    if (closing) return
    const now = monotonic()
    if (now >= deadline) {shutdown('duration-limit'); return}
    if (now - lastPulse > limits.hostTimeoutMs) {shutdown('host-unresponsive'); return}
    if (now - previousTick > 25) observation.counters.lateTicks++
    previousTick = now
    // Timer callbacks are wakeups, not a sample clock (Windows may round a
    // 10 ms wait to about 16 ms). Correct bounded ordinary timer jitter using
    // monotonic deadlines. A long pause never creates an unbounded burst.
    let due = Math.max(0, Math.floor((now - nextOutput) / 10) + 1)
    if (due > 3) {observation.counters.missedOutputTicks += due - 1; due = 1; nextOutput = now}
    nextOutput += due * 10
    while (queue.length && now - queue[0]!.queuedAt > limits.frameAgeMs) {
      queue.shift(); observation.counters.discardedOutputFrames++; release(1)
    }
    for (let i = 0; i < due && !closing; i++) {
      const frame = queue.shift()
      if (frame) release(1)
      try {
        // V8 IPC may deserialize a view inside a larger buffer. This addon checks
        // backing byteLength, so give native code a fresh exact-sized allocation.
        source!.onData({samples: frame ? new Int16Array(frame.samples) : new Int16Array(480), sampleRate: 48000, channelCount: 1, numberOfFrames: 480})
        if (frame) observation.counters.submittedFrames++; else observation.counters.silenceFrames++
      } catch {if (frame) observation.counters.failedOutputFrames++; shutdown('native-output-failed')}
    }
    if (!closing) outputTimer = setTimeout(output, Math.max(1, nextOutput - monotonic()))
  }
  outputTimer = setTimeout(output, 10)
  timers.push(setInterval(() => void stats(), 1000))
  send({op: 'ready'})
}
async function offer() {
  if (offered || answered) throw new Error('The offer has already been requested; this connection cannot renegotiate')
  offered = true
  await peer!.setLocalDescription(await peer!.createOffer())
  const gathered = await gatherIce(peer!, lifetime.signal, AbortSignal.timeout(7000))
  observation.offeredIce = {gathering: gathered.gathering, candidates: gathered.candidates, bounded: gathered.bounded}
  const sdp = gathered.sdp, mid = transceiver!.mid
  if (!mid || sdp.length > limits.sdpBytes) throw new Error('Unsupported local description')
  observation.mid = mid
  return {sdp, mid}
}
async function negotiate(message: Extract<WorkerInput, {op: 'offer' | 'answer'}>) {
  if (negotiation) {send({op: 'reply', request: message.request, error: 'Negotiation is busy'}); return}
  negotiation = true
  try {
    if (message.op === 'offer') send({op: 'reply', request: message.request, ...await offer()})
    else {
      if (!offered || answered || peer!.signalingState !== 'have-local-offer') throw new Error('Answer requires the original pending offer')
      // Restrict the public profile before passing the complete original SDP to
      // libwebrtc. Native errors may include SDP credentials; never echo them.
      const media = message.sdp.split(/\r?\n/).filter(line => line.startsWith('m='))
      if (message.sdp.length > limits.sdpBytes || media.length !== 1 || !/^m=audio [1-9][0-9]* /.test(media[0]!)
        || !message.sdp.split(/\r?\n/).includes('a=mid:' + transceiver!.mid)
        || !message.sdp.split(/\r?\n/).includes('a=sendrecv')) throw new Error('Answer must accept the single named duplex audio track')
      answered = true
      await peer!.setRemoteDescription({type: 'answer', sdp: message.sdp})
      send({op: 'reply', request: message.request})
    }
  } catch {send({op: 'reply', request: message.request, error: 'WebRTC negotiation failed; inspect the peer and open a new connection'}); shutdown('negotiation-failed')}
  finally {negotiation = false}
}
process.on('message', (message: WorkerInput) => {
  if (closing) return
  try {
    switch (message.op) {
      case 'init': init(message); break
      case 'offer': case 'answer': void negotiate(message); break
      case 'write':
        if (message.generation !== observation.generation || queue.length >= limits.sendFrames || message.samples.length !== 480) {
          observation.counters.discardedOutputFrames++; release(1)
        } else queue.push(message)
        break
      case 'cut': observation.generation = message.generation; discard(); send({op: 'reply', request: message.request}); break
      case 'credit': credits = Math.min(limits.receiveFrames, credits + 1); break
      case 'pulse': lastPulse = monotonic(); send({op: 'pulse'}); break
      case 'stats-ack': statsPending = false; break
      case 'close': shutdown('requested'); break
    }
  } catch {shutdown('worker-operation-failed')}
})
process.on('disconnect', () => shutdown('host-disconnected'))
process.on('uncaughtException', () => shutdown('worker-exception'))
process.on('unhandledRejection', () => shutdown('worker-rejection'))
setTimeout(() => {if (!initialized) shutdown('initialization-timeout')}, limits.hostTimeoutMs).unref()
