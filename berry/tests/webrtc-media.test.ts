import assert from "node:assert/strict"
import test from "node:test"
import OpusScript from "opusscript"
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket } from "werift"
import { WebRtcPeers } from "./fixtures/live-models.ts"
import { PcmPacer } from "../adapters/media/pcm-pacer.ts"
import { isJsonObject, type Json } from "../utils/json.ts"

test("PCM playout preserves sample order across chunks and ring wrap, at a continuous RTP clock", () => {
  const pacer = new PcmPacer(24000, 1)
  const expected = Uint8Array.from({ length: 60 * 960 }, (_, index) => index % 251)
  const output: Uint8Array[] = []
  pacer.push(expected.subarray(0, 48 * 960), 0)
  for (let n = 0; n < 40; n++) output.push(pacer.next(n * 20)!.data)
  pacer.push(expected.subarray(48 * 960, 48 * 960 + 134), 790)
  pacer.push(expected.subarray(48 * 960 + 134), 791)
  for (let n = 40; n < 60; n++) output.push(pacer.next(n * 20)!.data)
  assert.deepEqual(Buffer.concat(output), Buffer.from(expected))
  assert.equal(pacer.held, 0)
  assert.deepEqual(pacer.next(1200), { data: new Uint8Array(960), sequence: 60, timestamp: 57_600 })
  assert.equal(pacer.next(1201), undefined)
  // A tick 980 ms late: the time lost past the 200 ms catch-up bound is skipped, the bound's worth is sent in step.
  const resumed = pacer.next(2200)!
  assert.equal(resumed.sequence, 61)
  assert.equal(resumed.timestamp, 58_560 + 39 * 960, "39 slots of the stall are skipped")
  const burst = []
  for (let frame = pacer.next(2200); frame !== undefined; frame = pacer.next(2200)) burst.push(frame)
  assert.deepEqual(burst.map(frame => frame.sequence), [62, 63, 64, 65, 66, 67, 68, 69, 70, 71], "the frames within the bound follow at once, contiguous, the last the one due now")
  assert.equal(burst.at(-1)!.timestamp, resumed.timestamp + 10 * 960)
  assert.equal(pacer.next(2219), undefined, "and the clock stands where the audio is")
  assert.deepEqual(pacer.stats(), { frames: 60, silence: 12, underruns: 0, late: 10, maxLateMs: 980, skipped: 39, cuts: 0 })
})

test("a tick a little late sends the frame that fell due and the one due now, never skipping time", () => {
  const pacer = new PcmPacer(24000, 1)
  pacer.push(new Uint8Array(960 * 10).fill(3), 0)
  assert.equal(pacer.next(0)!.sequence, 0)
  assert.equal(pacer.next(45)!.sequence, 1, "the frame due at 20")
  assert.equal(pacer.next(45)!.sequence, 2, "the frame due at 40")
  assert.equal(pacer.next(45), undefined)
  const late = pacer.next(60)!
  assert.equal(late.sequence, 3)
  assert.equal(late.timestamp, 3 * 960, "RTP time is the audio's, contiguous")
  assert.equal(pacer.stats().late, 1)
  assert.equal(pacer.stats().skipped, 0)
})

test("PCM prebuffer, short final packet, cut and overflow are bounded", () => {
  const pacer = new PcmPacer(16000, 1)
  pacer.push(new Uint8Array(100).fill(7), 0)
  assert.ok(pacer.next(0)!.data.every(value => value === 0))
  assert.ok(pacer.next(40)!.data.every(value => value === 0))
  const tail = pacer.next(60)!.data
  assert.equal(tail.length, 640)
  assert.ok(tail.subarray(0, 100).every(value => value === 7))
  assert.ok(tail.subarray(100).every(value => value === 0))
  assert.throws(() => pacer.push(new Uint8Array(1), 80), /complete samples/)
  pacer.push(new Uint8Array(32_000).fill(9), 80)
  assert.throws(() => pacer.push(new Uint8Array(2), 80), /queue exceeded/)
  pacer.cut()
  assert.equal(pacer.held, 0)
  assert.ok(pacer.next(80)!.data.every(value => value === 0))
})

test("WebRTC exchanges real Opus through ICE/DTLS/SRTP at the provider's two native PCM rates", { timeout: 15_000 }, async () => {
  const client = new RTCPeerConnection({ iceServers: [], codecs: {
    audio: [new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 109 })], video: [],
  } })
  const microphone = new MediaStreamTrack({ kind: "audio" })
  const sender = client.addTrack(microphone)
  const encoder = new OpusScript(48000, 1, OpusScript.Application.VOIP)
  const decoder = new OpusScript(48000, 1, OpusScript.Application.VOIP)
  const signals: Json[] = [], inbound: Uint8Array[] = [], outbound: RtpPacket[] = [], failures: Error[] = []
  const peer = new WebRtcPeers({ setupMs: 10_000 }).create({
    onSignal: signal => { signals.push(signal) }, onAudio: data => { inbound.push(data) },
    onClose: error => { if (error) failures.push(error) },
  })
  const wait = async (predicate: () => boolean) => {
    const end = Date.now() + 5000
    while (!predicate()) { if (Date.now() > end) throw new Error("media observation timed out"); await new Promise(resolve => setTimeout(resolve, 10)) }
  }
  try {
    client.onTrack.subscribe(track => track.onReceiveRtp.subscribe(packet => { outbound.push(packet) }))
    await client.setLocalDescription(await client.createOffer())
    await peer.signal({ type: "offer", sdp: client.localDescription!.sdp })
    const answer = signals.find(signal => isJsonObject(signal) && signal["type"] === "answer")
    assert.ok(isJsonObject(answer) && typeof answer["sdp"] === "string")
    await client.setRemoteDescription({ type: "answer", sdp: answer["sdp"] })
    await peer.ready
    peer.configure({ input: 16000, output: 24000 })
    const pcm = Buffer.alloc(1920)
    for (let n = 0; n < 960; n++) pcm.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / 48000) * 10_000), n * 2)
    const payload = encoder.encode(pcm, 960)
    const packet = new RtpPacket(new RtpHeader({ payloadType: 109, sequenceNumber: 22, timestamp: 960, ssrc: sender.ssrc }), payload)
    microphone.writeRtp(packet)
    await wait(() => inbound.length > 0)
    assert.equal(inbound[0]!.byteLength, 640, "Gemini receives 320 mono PCM16 samples per 20 ms")
    assert.ok(inbound[0]!.some(value => value !== 0))
    microphone.writeRtp(packet)
    peer.write(new Uint8Array(24000 / 50 * 2 * 3).fill(20))
    await wait(() => outbound.length >= 5)
    assert.equal(inbound.length, 1, "duplicate RTP must not replay microphone audio")
    for (const output of outbound) {
      assert.equal(output.header.payloadType, 109, "use the negotiated payload type")
      assert.equal(decoder.decode(output.payload).byteLength, 1920, "browser decodes at 48 kHz")
    }
    for (let n = 1; n < outbound.length; n++) {
      const ticks = (outbound[n]!.header.timestamp - outbound[n - 1]!.header.timestamp) >>> 0
      assert.ok(ticks >= 960 && ticks % 960 === 0)
    }
    assert.deepEqual(failures, [])
    peer.cut()
    await peer.close(true)
    await peer.close()
    assert.throws(() => peer.write(new Uint8Array(2)), /not ready/)
    await assert.rejects(peer.signal({ type: "offer", sdp: "" }), /closed/)
  } finally { await peer.close(); await client.close(); encoder.delete(); decoder.delete() }
})

test("a second audio line, sent only, is the computer's sound: each line decodes on its own and says its source", { timeout: 15_000 }, async () => {
  // One transport for both lines, as browsers bundle them.
  const client = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle", codecs: {
    audio: [new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 109 })], video: [],
  } })
  const microphone = new MediaStreamTrack({ kind: "audio" }), system = new MediaStreamTrack({ kind: "audio" })
  const heard = client.addTransceiver(microphone, { direction: "sendrecv" }), played = client.addTransceiver(system, { direction: "sendonly" })
  const encoder = new OpusScript(48000, 1, OpusScript.Application.VOIP)
  const signals: Json[] = [], inbound: { source: string; bytes: number }[] = []
  const peer = new WebRtcPeers({ setupMs: 10_000 }).create({ onSignal: signal => { signals.push(signal) }, onAudio: (data, source) => { inbound.push({ source, bytes: data.byteLength }) }, onClose: () => {} })
  const wait = async (predicate: () => boolean) => {
    const end = Date.now() + 5000
    while (!predicate()) { if (Date.now() > end) throw new Error("media observation timed out"); await new Promise(resolve => setTimeout(resolve, 10)) }
  }
  try {
    await client.setLocalDescription(await client.createOffer())
    await peer.signal({ type: "offer", sdp: client.localDescription!.sdp })
    const answer = signals.find(signal => isJsonObject(signal) && signal["type"] === "answer")
    assert.ok(isJsonObject(answer) && typeof answer["sdp"] === "string")
    await client.setRemoteDescription({ type: "answer", sdp: answer["sdp"] })
    await peer.ready
    peer.configure({ input: 16000, output: 16000 })
    const tone = Buffer.alloc(1920)
    for (let n = 0; n < 960; n++) tone.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / 48000) * 10_000), n * 2)
    const payload = encoder.encode(tone, 960)
    microphone.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 109, sequenceNumber: 7, timestamp: 960, ssrc: heard.sender.ssrc }), payload))
    system.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 109, sequenceNumber: 7, timestamp: 960, ssrc: played.sender.ssrc }), payload))
    system.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 109, sequenceNumber: 8, timestamp: 1920, ssrc: played.sender.ssrc }), payload))
    await wait(() => inbound.length >= 3)
    assert.deepEqual(inbound.map(frame => frame.source).sort(), ["microphone", "system", "system"], "the same sequence number on two lines is two lines' sound, not a replay")
    assert.ok(inbound.every(frame => frame.bytes === 640))
  } finally { await peer.close(); await client.close(); encoder.delete() }
})

test("WebRTC refuses excess candidates and releases an unfinished handshake", async () => {
  const peer = new WebRtcPeers().create({ onSignal: () => {}, onAudio: () => {}, onClose: () => {} })
  try {
    for (let n = 0; n < 64; n++) await peer.signal({ type: "candidate", candidate: { candidate: "" } })
    await assert.rejects(peer.signal({ type: "candidate", candidate: { candidate: "" } }), /bound exceeded/)
    await assert.rejects(peer.signal({ type: "offer", sdp: "" }), /duplex Opus/)
  } finally { await peer.close() }
  await assert.rejects(peer.ready, /closed/)
})

test("closing WebRTC during SDP negotiation cannot publish a late answer", { timeout: 10_000 }, async () => {
  const client = new RTCPeerConnection({ iceServers: [] })
  client.addTrack(new MediaStreamTrack({ kind: "audio" }))
  const signals: Json[] = []
  const peer = new WebRtcPeers().create({ onSignal: signal => { signals.push(signal) }, onAudio: () => {}, onClose: () => {} })
  try {
    const offer = await client.createOffer()
    const negotiating = peer.signal({ type: "offer", sdp: offer.sdp })
    await peer.close()
    await negotiating.catch(() => undefined)
    await assert.rejects(peer.ready, /closed/)
    assert.deepEqual(signals, [])
  } finally { await peer.close(); await client.close() }
})

test("WebRTC setup has a terminal deadline even without an offer", { timeout: 3000 }, async () => {
  let failures = 0
  const peer = new WebRtcPeers({ setupMs: 30 }).create({ onSignal: () => {}, onAudio: () => {}, onClose: () => { failures++ } })
  // The application owns the process lifetime; the adapter's timer is unref'ed.
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(peer.ready, /timed out/); assert.equal(failures, 1) }
  finally { clearTimeout(keepAlive); await peer.close() }
})
