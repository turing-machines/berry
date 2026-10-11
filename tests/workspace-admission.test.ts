import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {directoryAllowance} from '../adapters/workspace/directory.ts'

test('queued workspace edits retain the admitted replacements', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const workspace = new Workspace(directory), signal = AbortSignal.timeout(10000)
  await writeFile(join(directory, 'original.txt'), 'before')
  const original = await workspace.read('original.txt', signal)
  const edits = [{oldText: 'before', newText: 'admitted'}]
  const pending = workspace.editMany('original.txt', original.version, edits, signal)
  edits[0]!.newText = 'changed after admission'
  await pending
  assert.equal(await readFile(join(directory, 'original.txt'), 'utf8'), 'admitted')
})

test('queued directory capture retains the admitted byte allowance', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-directory-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'original.txt'), 'too large')
  const workspace = new Workspace(directory), allowance = {...directoryAllowance, fileBytes: 1}
  const pending = workspace.capture('.', AbortSignal.timeout(10000), allowance)
  allowance.fileBytes = 1024
  await assert.rejects(pending, /at most|byte limit/)
})
