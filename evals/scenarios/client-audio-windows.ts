import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'client-audio-windows', version: '5', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Packaged Windows renderer and native WebRTC use synthetic media in an isolated profile through the normal account boundary.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: context.input.externalRelay ? ['BERRY_TURN_TEST_ISSUER'] : []})
    await desktop.run('evals/journeys/client-audio.ts', {...context.input, diagnose: true})
  },
  graders: [{id: 'packaged-audio', version: '6', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    assert.equal(result.capture, 'synthetic')
    if (result.finite) assert.equal(result.requests, 0)
    assert.equal(result.before, 0)
    assert.equal(result.connected.captures, 1)
    assert.equal(result.connected.peer, 'connected')
    assert.ok(result.connected.received > 0 && result.samples > 4800 && result.submitted > 4800)
    assert.equal(result.muted, true)
    assert.ok(result.ended.tracks.every((state: string) => state === 'ended'))
    assert.equal(result.ended.peer, 'closed')
    assert.equal(result.outcome.status, 'completed')
    assert.equal(result.outcome.content.release, 'confirmed')
    assert.equal(result.restoredCaptures, 1)
    const probe = await evidence.json<any>('desktop/native-probe')
    assert.equal(probe.ready, true)
    assert.equal(probe.exit.code, 0)
    assert.equal(probe.overflow, false)
    const stages = await evidence.json<any>('desktop/native-stages')
    assert.equal(stages.stage, 'ready')
    assert.ok(stages.sender.every((codec: any) => Number.isSafeInteger(codec.clockRate) && codec.clockRate > 0))
    assert.equal(stages.sender.find((codec: any) => codec.mimeType === 'audio/opus').clockRate, 48000)
    const artifact = await evidence.json<any>('desktop/native-artifact')
    assert.ok(['3b907070a8cb78aaf1f7a2c5cb63332bd6a8c4fe717e3e922f81da76851721ac',
      '234b7f2993c778ed88f5b0d11005c071b23cba64d02fef9f0c1a9cf201b4b9cb'].includes(artifact.binary))
    if (artifact.selection) {
      assert.deepEqual(artifact.selection, {platform: 'win32', arch: 'x64', sha256: artifact.binary})
      assert.equal(artifact.nativeImplementation, '@roamhq/wrtc@0.10.0+berry.source-tls.' + artifact.binary)
    } else assert.equal(artifact.binary, '3b907070a8cb78aaf1f7a2c5cb63332bd6a8c4fe717e3e922f81da76851721ac')
    assert.equal(Object.keys(artifact.production).length, 7)
    assert.match(artifact.production['adapters/webrtc/gathering.ts'], /^[a-f0-9]{64}$/)
    if (result.externalRelay) {
      const selected = result.connected.candidates
      assert.equal(selected.local, 'relay'); assert.equal(selected.remote, 'relay')
      assert.equal(selected.localAddress, result.expectedRelayAddress); assert.equal(selected.remoteAddress, result.expectedRelayAddress)
      assert.equal(selected.relayProtocol, result.externalRelay.startsWith('turns:') ? 'tls' : result.externalRelay.endsWith('=udp') ? 'udp' : 'tcp')
    }
    return {status: 'pass', explanation: 'The pinned Windows client explicitly opens synthetic audio, exchanges native RTP over the requested route, mutes and joins local/native release. Restored invitations do not reacquire media. This does not qualify physical IO, sustained WAN or live model quality.',
      evidence: ['desktop/result', 'desktop/audio.png', 'desktop/controlled-history.bundle', 'desktop/launch/2', 'desktop/native-artifact', 'desktop/native-probe', 'desktop/native-stages']}
  }}],
})
