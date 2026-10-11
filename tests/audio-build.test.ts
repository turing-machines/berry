import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildWindowsAudio} from '../components/audio/build.ts'

test('unchanged Windows audio retains exact executable bytes without a compiler', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-audio-build-')), output = join(root, 'next/wasapi.exe')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const executable = Buffer.from('MZ controlled immutable previous executable')
  const retained = {source: readFileSync('components/audio/wasapi.cs'), executable}
  buildWindowsAudio(output, retained)
  assert.deepEqual(readFileSync(output), executable)
  buildWindowsAudio(output, retained)
  assert.deepEqual(readFileSync(output), executable, 'A repeated build keeps the accepted resource identity')
  retained.source = Buffer.from('Different implementation')
  assert.throws(() => buildWindowsAudio(output, retained), /source differs/)
  assert.deepEqual(readFileSync(output), executable, 'An incompatible input cannot replace the output')
  retained.source = readFileSync('components/audio/wasapi.cs')
  retained.executable = Buffer.alloc(0)
  assert.throws(() => buildWindowsAudio(output, retained), /empty/)
  assert.deepEqual(readFileSync(output), executable, 'Missing provenance cannot silently compile a replacement')
})
