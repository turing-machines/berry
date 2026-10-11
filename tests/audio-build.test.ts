import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildWindowsAudio} from '../components/audio/build.ts'

test('unchanged Windows audio retains exact executable bytes without a compiler', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-audio-build-')), retained = join(root, 'previous'), output = join(root, 'next/wasapi.exe')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(retained)
  writeFileSync(join(retained, 'wasapi.cs'), readFileSync('components/audio/wasapi.cs'))
  const executable = Buffer.from('MZ controlled immutable previous executable')
  writeFileSync(join(retained, 'wasapi.exe'), executable)
  buildWindowsAudio(output, retained)
  assert.deepEqual(readFileSync(output), executable)
  buildWindowsAudio(output, retained)
  assert.deepEqual(readFileSync(output), executable, 'A repeated build keeps the accepted resource identity')
  writeFileSync(join(retained, 'wasapi.cs'), 'Different implementation')
  assert.throws(() => buildWindowsAudio(output, retained), /source differs/)
  assert.deepEqual(readFileSync(output), executable, 'An incompatible input cannot replace the output')
  writeFileSync(join(retained, 'wasapi.cs'), readFileSync('components/audio/wasapi.cs'))
  rmSync(join(retained, 'wasapi.exe'))
  assert.throws(() => buildWindowsAudio(output, retained), /ENOENT/)
  assert.deepEqual(readFileSync(output), executable, 'Missing provenance cannot silently compile a replacement')
})
