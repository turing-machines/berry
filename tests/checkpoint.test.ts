import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, chmod, stat, symlink} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {captureCheckpoint, restoreCheckpoint, checkpointLimits} from '../composition/checkpoint.ts'

const signal = new AbortController().signal
test('one offline checkpoint restores exact History, State, binary and large files, modes and empty directories', async t => {
  const path = await mkdtemp(join(tmpdir(), 'berry-checkpoint-'))
  t.after(() => rm(path, {recursive: true, force: true}))
  const state = join(path, 'source.sqlite'), workspace = join(path, 'source')
  await mkdir(join(workspace, 'empty'), {recursive: true})
  const binary = Buffer.alloc(1024 * 1024 + 7, 187)
  await writeFile(join(workspace, 'binary'), binary)
  await writeFile(join(workspace, 'run.sh'), '#!/bin/sh\necho checkpoint\n')
  await chmod(join(workspace, 'run.sh'), 0o700)
  const history = await History.open(new FileStore(state), () => 'checkpoint-fixture')
  await new State(history).set('user', 'accepted', 0, {kept: true})
  const expected = await history.export()
  await assert.rejects(captureCheckpoint(state, workspace, signal), /locked/)
  await history.close()
  const bytes = await captureCheckpoint(state, workspace, signal)
  const output = join(path, 'restored'), receipt = await restoreCheckpoint(bytes, output, signal)
  assert.equal(receipt.machineId, 'checkpoint-fixture')
  assert.equal(JSON.parse(await readFile(join(output, 'checkpoint.json'), 'utf8')).root, receipt.root)
  assert.deepEqual(await readFile(join(output, 'workspace/binary')), binary)
  assert.deepEqual(await readdir(join(output, 'workspace/empty')), [])
  if (process.platform !== 'win32') assert.equal((await stat(join(output, 'workspace/run.sh'))).mode & 0o777, 0o700)
  const restored = await History.open(new FileStore(join(output, 'machine.sqlite')), () => 'unused')
  try {
    assert.deepEqual(await restored.export(), expected)
    assert.deepEqual((await new State(restored).get('user', 'accepted')).value, {kept: true})
  } finally { await restored.close() }
  await assert.rejects(restoreCheckpoint(bytes, output, signal), /EEXIST/)
  assert.deepEqual(await readFile(join(output, 'workspace/binary')), binary)
})

test('checkpoint refuses missing state, links, invalid component roots and cancelled restore before publication', async t => {
  const path = await mkdtemp(join(tmpdir(), 'berry-checkpoint-refusal-'))
  t.after(() => rm(path, {recursive: true, force: true}))
  const state = join(path, 'source.sqlite'), workspace = join(path, 'source'), output = join(path, 'restored')
  await mkdir(workspace)
  await assert.rejects(captureCheckpoint(state, workspace, signal), /ENOENT/)
  assert.equal(existsSync(state), false)
  const history = await History.open(new FileStore(state), () => 'checkpoint-refusal')
  await history.close()
  const bytes = await captureCheckpoint(state, workspace, signal)
  const {memory, root} = importBundle(bytes, checkpointLimits)
  const value = memory.get(root) as {history: {$ref: string}; workspace: {$ref: string}}
  const wrong = memory.put({type: 'machine-checkpoint', version: 1, history: value.workspace, workspace: value.workspace})
  await assert.rejects(restoreCheckpoint(exportBundle(memory, wrong), output, signal))
  const bad = new Memory(), broken = bad.put({type: 'machine-checkpoint', version: 1,
    history: reference(bad.put(null)), workspace: reference(bad.put('bad directory'))})
  await assert.rejects(restoreCheckpoint(exportBundle(bad, broken), output, signal))
  const abort = new AbortController(); abort.abort()
  await assert.rejects(restoreCheckpoint(bytes, output, abort.signal), /abort/i)
  assert.equal(existsSync(output), false)
  await symlink(workspace, join(workspace, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(captureCheckpoint(state, workspace, signal), /Links/)
})
