import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AVFoundationAudioComponent} from '../components/audio/avfoundation-component.ts'
import {buildMacAudio} from '../components/audio/build.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {distribution} from '../composition/distribution.ts'

test('macOS audio is an ordinary published component and refuses activation on another OS', async () => {
  const source = distribution.component('berry/avfoundation-audio@1')!
  assert.ok(source)
  assert.deepEqual((await source.load()).package, AVFoundationAudioComponent.package)
  if (process.platform !== 'darwin') {
    const component = new AVFoundationAudioComponent({clock: new SystemClock(), environment: {}}, {id: 'macos-input', version: 1,
      selection: {package: AVFoundationAudioComponent.package, configuration: AVFoundationAudioComponent.package.defaults!, dependencies: {}, enabled: true}})
    await assert.rejects(component.start(), /unavailable on this host platform/)
    await component.close()
  }
})

test('actual macOS audio binary validates and frames native sample buffers without opening a microphone', {skip: process.platform !== 'darwin'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-macos-audio-')), helper = join(root, 'avfoundation')
  t.after(() => rm(root, {recursive: true, force: true}))
  buildMacAudio(helper)
  const run = (args: string[], input?: string) => execFileSync(helper, args, {encoding: 'utf8', timeout: 10000,
    maxBuffer: 2 * 1024 * 1024, ...(input === undefined ? {} : {input})})
  const scope = run(['scope']).trim()
  assert.match(scope, /^[a-f0-9]{64}$/)
  assert.equal(run(['scope']).trim(), scope)
  const result = JSON.parse(run(['self-test']))
  assert.equal(result.selfTest, true)
  assert.equal(result.invalidFormatRefused, true)
  assert.equal(result.finite.status, 'complete')
  assert.equal(result.finite.samples, 1000)
  assert.equal(Buffer.from(result.finite.pcm16, 'base64').length, 2000)
  assert.equal(result.finite.discardedTailSamples, 24)
  assert.equal(result.cancelled.status, 'partial')
  assert.deepEqual(result.recording.map((frame: any) => [frame.kind, frame.sequence, frame.offset]), [
    ['segment', 0, 0], ['segment', 1, 16000], ['end', 2, 32000],
  ])
  const discovery = JSON.parse(run([], JSON.stringify({operation: 'sources', scope}) + '\n'))
  assert.equal(discovery.complete, true)
  assert.ok(Array.isArray(discovery.sources))
  assert.throws(() => run([], JSON.stringify({operation: 'sources', scope: '0'.repeat(64)}) + '\n'))
})
