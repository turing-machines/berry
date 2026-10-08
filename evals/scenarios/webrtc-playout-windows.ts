import {spawnSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import assert from 'node:assert/strict'

export default scenario({id: 'webrtc-playout-windows', version: '4', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 33554432,
  description: 'An eight-second continuous source tone through the actual audio attachment and pinned Windows WebRTC output, independently recorded at the browser receiver. No physical microphone or model inference.',
  async run(context) {
    if (typeof context.input.ffmpeg !== 'string') throw new Error('Supply the local FFmpeg executable for independent receiver decoding')
    const bytes = await readFile(context.input.ffmpeg)
    await context.evidence.json('decoder', {path: context.input.ffmpeg, sha256: createHash('sha256').update(bytes).digest('hex')})
    const desktop = await DesktopDriver.open(context, {credentials: context.input.externalRelay ? ['BERRY_TURN_TEST_ISSUER'] : []})
    await desktop.run('evals/journeys/client-audio.ts', {quality: true, stream: context.input.stream === true, burst: context.input.burst === true,
      ...(context.input.externalRelay ? {externalRelay: context.input.externalRelay, expectedRelayAddress: context.input.expectedRelayAddress} : {})})
  },
  graders: [{id: 'continuous-received-tone', version: '2', required: true, async assess(evidence) {
    const journey = await evidence.json<any>('desktop/journey')
    if (journey.input.externalRelay) {
      const connected = await evidence.json<any>('desktop/turn/connected')
      assert.equal(connected.candidates.local, 'relay'); assert.equal(connected.candidates.remote, 'relay')
      assert.equal(connected.candidates.localAddress, journey.input.expectedRelayAddress)
      assert.equal(connected.candidates.remoteAddress, journey.input.expectedRelayAddress)
      assert.equal(connected.candidates.relayProtocol, journey.input.externalRelay.startsWith('turns:') ? 'tls' : journey.input.externalRelay.endsWith('=udp') ? 'udp' : 'tcp')
    }
    const decoder = await evidence.json<{path: string; sha256: string}>('decoder')
    if (createHash('sha256').update(await readFile(decoder.path)).digest('hex') !== decoder.sha256) throw new Error('The decoder changed')
    const decoded = spawnSync(decoder.path, ['-v', 'error', '-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', '48000', 'pipe:1'],
      {input: await evidence.bytes('desktop/quality/received.webm'), timeout: 20000, maxBuffer: 8388608})
    if (decoded.status !== 0 || decoded.stdout.length % 4) throw new Error('Could not decode the retained receiver recording')
    const pcm = decoded.stdout, windows: {rms: number; coherent: number}[] = []
    for (let start = 0; start + 960 <= pcm.length / 4; start += 480) {
      let energy = 0, sine = 0, cosine = 0
      for (let i = 0; i < 960; i++) {
        const value = pcm.readFloatLE((start + i) * 4), phase = 2 * Math.PI * 997 * i / 48000
        energy += value * value; sine += value * Math.sin(phase); cosine += value * Math.cos(phase)
      }
      windows.push({rms: Math.sqrt(energy / 960), coherent: energy ? 2 * (sine * sine + cosine * cosine) / (960 * energy) : 0})
    }
    const first = windows.findIndex(frame => frame.rms > 0.08), last = windows.findLastIndex(frame => frame.rms > 0.08)
    const interior = windows.slice(first + 20, last - 20), low = interior.filter(frame => frame.rms < 0.12).length
    const distorted = interior.filter(frame => frame.coherent < 0.9).length
    const durationMs = (last - first + 1) * 10
    const end = await evidence.json<any>('desktop/quality/end')
    const ok = first >= 0 && Math.abs(durationMs - 8000) <= 160 && interior.length > 700
      && low <= 2 && distorted / interior.length <= 0.01
      && end.browser.peer === 'closed' && end.browser.tracks.every((state: string) => state === 'ended')
      && end.outcome.content.release === 'confirmed'
    return {status: ok ? 'pass' : 'fail', explanation: 'The decoded receiver must preserve the eight-second tone within 2% duration, with at most 20 ms of low-energy windows and at least 99% coherent interior windows. Codec startup/tail margins are excluded. The original source and receiver recording remain retained; RTP byte counts alone cannot pass this grade. This does not establish physical speaker acoustics or speech quality.',
      evidence: ['decoder', 'desktop/quality/source.pcm', 'desktop/quality/received.webm', 'desktop/quality/output', 'desktop/quality/end'],
      metrics: {durationMs, interiorWindows: interior.length, lowEnergyWindows: low, distortedWindows: distorted}}
  }}],
})
