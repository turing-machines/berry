import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {formatPatch} from '../utils/workspace-patch.ts'

test('queued workspace patches serialize with observations and independent writes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const workspace = new Workspace(directory), signal = AbortSignal.timeout(10000)
  await writeFile(join(directory, 'original.txt'), 'before')
  const original = await workspace.read('original.txt', signal)
  const patch = formatPatch([{path: 'original.txt', version: original.version, hunks: [{rows: [
    {kind: 'removed', text: 'before'},
    {kind: 'added', text: 'admitted'},
  ]}]}])
  const pending = Promise.all([workspace.patch(patch, signal),
    workspace.inspect('original.txt', signal), workspace.write('other.txt', 'independent', undefined, signal)])
  const [receipt, observed] = await pending
  assert.equal(observed.version, receipt.files[0]!.version)
  assert.equal(await readFile(join(directory, 'original.txt'), 'utf8'), 'admitted')
})

test('streamed patches on files over 1 MiB preserve endings, report lines across chunk boundaries, and fail closed on ambiguity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-locations-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const workspace = new Workspace(directory), name = 'source.txt'
  const prefix = '\r\n'.repeat(127)
  // Line 128 exceeds 1 MiB so lines 129-130 cross the streaming chunk boundary.
  const before = prefix + 'x'.repeat(1_048_574 - prefix.length - 3) + '\n'
  const original = await workspace.write(name, before + '  old\r\n  keep\r\n  tail', undefined, t.signal)
  const receipt = await workspace.patch(formatPatch([{
    path: name, version: original.version, hunks: [
      {rows: [
        {kind: 'removed', text: '  old'},
        {kind: 'added', text: '  a'},
        {kind: 'added', text: '  b'},
        {kind: 'context', text: '  keep'},
      ]},
      {rows: [
        {kind: 'context', text: '  keep'},
        {kind: 'removed', text: '  tail'},
        {kind: 'added', text: '  done'},
      ]},
    ],
  }]), t.signal)
  assert.deepEqual(receipt.files[0]!.hunks, [
    {old: 129, next: 129},
    {old: 130, next: 131},
  ])
  assert.equal(await readFile(join(directory, name), 'utf8'), before + '  a\r\n  b\r\n  keep\r\n  done')

  const dup = await workspace.write(name, before + '  same\r\n  same', receipt.files[0]!.version, t.signal)
  await assert.rejects(workspace.patch(formatPatch([{
    path: name, version: dup.version, hunks: [{rows: [
      {kind: 'removed', text: '  same'},
      {kind: 'added', text: '  changed'},
    ]}],
  }]), t.signal), /multiple matches were found \(lines 129, 130\)/)
  assert.equal(await readFile(join(directory, name), 'utf8'), before + '  same\r\n  same')

  // Anchor disambiguates the second occurrence cleanly via *** End of File.
  const eofEdit = await workspace.patch(formatPatch([{
    path: name, version: dup.version, hunks: [{eof: true, rows: [
      {kind: 'removed', text: '  same'},
      {kind: 'added', text: '  last'},
    ]}],
  }]), t.signal)
  assert.deepEqual(eofEdit.files[0]!.hunks, [{old: 130, next: 130}])
  assert.equal(await readFile(join(directory, name), 'utf8'), before + '  same\r\n  last')
})
