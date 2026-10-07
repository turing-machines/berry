import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildWindowsWebRTC, correctWindowsNative} from '../components/webrtc/build.ts'

test('the native backport rejects unknown bytes without modifying the input artifact', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-native-build-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'wrtc.node'), bytes = Buffer.from('Unqualified native artifact')
  await writeFile(path, bytes)
  assert.throws(() => correctWindowsNative(bytes), /exact reviewed input/)
  assert.throws(() => buildWindowsWebRTC(path), /exact reviewed input/)
  assert.deepEqual(await readFile(path), bytes)
})
