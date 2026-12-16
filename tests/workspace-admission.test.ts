import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'

test('queued workspace edits retain the admitted replacements', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const workspace = new Workspace(directory), signal = AbortSignal.timeout(10000)
  await writeFile(join(directory, 'original.txt'), 'before')
  const original = await workspace.read('original.txt', signal)
  const edits = [{oldText: 'before', newText: 'admitted'}]
  const pending = Promise.all([workspace.editMany('original.txt', original.version, edits, signal),
    workspace.inspect('original.txt', signal), workspace.write('other.txt', 'independent', undefined, signal)])
  edits[0]!.newText = 'changed after admission'
  const [edit, observed] = await pending
  assert.equal(observed.version, edit.version)
  assert.equal(await readFile(join(directory, 'original.txt'), 'utf8'), 'admitted')
})

test('file edits report matched lines across reads and successive replacements', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-locations-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const workspace = new Workspace(directory), name = 'source.txt'
  const prefix = '\r\n'.repeat(127)
  const before = prefix + 'x'.repeat(1_048_574 - prefix.length - 3) + '\n  '
  const original = await workspace.write(name, before + 'old\r\n  old', undefined, t.signal)
  const receipt = await workspace.editMany(name, original.version, [
    {oldText: 'old', newText: 'a\nb', replaceAll: true},
    {oldText: 'b\r\n  a', newText: 'done'},
  ], t.signal)
  const indent = {spaces: 2, tabs: 0}, flush = {spaces: 0, tabs: 0}
  assert.deepEqual(receipt.applied, [
    {matches: 2, locations: [{old: 129, next: 129, oldIndent: indent, nextIndent: indent},
      {old: 130, next: 131, oldIndent: indent, nextIndent: indent}]},
    {matches: 1, locations: [{old: 130, next: 130, oldIndent: flush, nextIndent: flush}]},
  ])
  assert.equal(await readFile(join(directory, name), 'utf8'), before + 'a\ndone\nb')
  // The first 'aa' ends on a read boundary; the second overlaps it by one byte.
  const overlap = await workspace.write(name, before + 'aaa', receipt.version, t.signal)
  await assert.rejects(workspace.edit(name, overlap.version, 'aa', 'z', t.signal), /multiple matches/)
  assert.equal(await readFile(join(directory, name), 'utf8'), before + 'aaa')
  const once = await workspace.editMany(name, overlap.version, [{oldText: 'aa', newText: 'z', replaceAll: true}], t.signal)
  assert.equal(once.applied[0]!.matches, 1)
  assert.equal(await readFile(join(directory, name), 'utf8'), before + 'za')
})
