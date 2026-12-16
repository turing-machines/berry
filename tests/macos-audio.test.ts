import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {platformAudio} from '../adapters/audio/platform.ts'
import {buildMacAudio} from '../scripts/macos-native.ts'

test('macOS input refuses activation on another OS', {skip: process.platform === 'darwin'}, async () => {
  const input = platformAudio({BERRY_MICROPHONE: 'avfoundation-audio'})!
  try {await assert.rejects(input.start(), /unavailable on this host platform/)} finally {await input.close()}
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
