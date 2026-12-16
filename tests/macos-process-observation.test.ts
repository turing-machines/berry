import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildMacProcessObservation, macNativeToolchain} from '../scripts/macos-native.ts'
import {readMacProcesses, observeMacProcesses} from '../adapters/computer/process-observation.ts'

const frame = (entries: readonly (readonly [string, string])[]) =>
  Buffer.from('berry-macos-processes-v1\0' + entries.flatMap(value => [...value]).join('\0') + '\0')

test('native macOS process frames distinguish Unicode paths, spaces, controls and literal escaped spellings', () => {
  const unicode = '/Applications/é 🍓.app/Contents/MacOS/Berry', literal = '/Applications/M-CM-) M-pM-^_M-^MM-^S.app/Contents/MacOS/Berry'
  const unusual = '/Users/person/space \\ and\nline\twith tab/Node'
  const table = readMacProcesses(frame([['12', unicode], ['34', literal], ['56', unusual], ['78', '']]))
  assert.equal(table.get(12), unicode)
  assert.equal(table.get(34), literal)
  assert.equal(table.get(56), unusual)
  assert.equal(table.get(78), '', 'Unavailable path evidence retains the PID; it cannot confirm owner exit')
  assert.notEqual(table.get(12), table.get(34))
})

test('native macOS process frames refuse incomplete, malformed, ambiguous and oversized observations', async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from('berry-macos-processes-v1\0'), frame([]),
    Buffer.from('berry-macos-processes-v1\0' + '12\0/path'), Buffer.from('berry-macos-processes-v2\0' + '12\0/path\0'),
    Buffer.concat([frame([['12', '/path']]), Buffer.from([255, 0])]),
    Buffer.from('\ufeff' + frame([['12', '/path']]).toString()),
    frame([['12', '/first'], ['12', '/second']]), frame([['0', '/zero']]), frame([['2147483648', '/large']]),
    frame([['12', 'relative']]), frame([['12', '/' + '🍓'.repeat(1024)]]), Buffer.alloc(8 * 1024 * 1024 + 1)])
    assert.throws(() => readMacProcesses(bytes))
  if (process.platform !== 'darwin') {
    assert.throws(() => macNativeToolchain(), /native Mac/)
    await assert.rejects(observeMacProcesses('/not-executed'), /requires a Mac/)
  }
})

test('macOS process observation keeps its ordinary bound unless the caller grants a first-execution allowance', {skip: process.platform !== 'darwin'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-macos-first-execution-')), helper = join(root, 'process-observation')
  t.after(() => rm(root, {recursive: true, force: true}))
  // Stands in for a helper whose first execution waits for OS code assessment.
  await writeFile(helper, "#!/bin/sh\nsleep 1\nprintf 'berry-macos-processes-v1\\0%s\\0/assessed\\0' \"$PPID\"\n", {mode: 0o755})
  await assert.rejects(observeMacProcesses(helper, t.signal, 200))
  assert.equal((await observeMacProcesses(helper, t.signal, 10000)).get(process.pid), '/assessed')
})

test('the actual macOS libproc helper observes the caller and its own executable in a Unicode directory', {skip: process.platform !== 'darwin'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-macos-processes-')), helper = join(root, 'Résumé 🍓 M-?', 'process-observation')
  t.after(() => rm(root, {recursive: true, force: true}))
  buildMacProcessObservation(helper)
  const processes = await observeMacProcesses(helper, t.signal)
  assert.equal(processes.get(process.pid), await realpath(process.execPath))
  assert.ok([...processes.values()].includes(await realpath(helper)))
})
