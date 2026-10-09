import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, rename, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {hostConfiguration} from '../composition/host-configuration.ts'

test('host workspace scope survives remount identity while live replacement still refuses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-identity-'))
  try {
    const path = join(root, 'workspace'), identity = 'sha256:' + 'a'.repeat(64)
    await mkdir(path)
    await writeFile(join(path, 'original.txt'), 'retained')
    const original = new Workspace(path, undefined, identity), physical = new Workspace(path)
    await rename(path, join(root, 'old-mount'))
    await mkdir(path)
    await writeFile(join(path, 'original.txt'), 'retained')
    const reopened = new Workspace(path, undefined, identity)
    assert.equal(reopened.version, original.version)
    assert.notEqual(new Workspace(path).version, physical.version)
    assert.notEqual(new Workspace(path, undefined, 'sha256:' + 'b'.repeat(64)).version, original.version)
    await assert.rejects(original.path('original.txt'), /Workspace root has changed/)
    await assert.rejects(physical.path('original.txt'), /Workspace root has changed/)
    assert.equal((await reopened.read('original.txt', new AbortController().signal)).content, 'retained')
    // Equal host assertions do not attest storage continuity. The supplier must
    // independently validate its volume and fence the previous writer.
    assert.throws(() => new Workspace(path, undefined, ''), /host scope digest/)
  } finally {await rm(root, {recursive: true, force: true})}
})

test('only explicit validated host configuration selects workspace scope', () => {
  assert.equal(hostConfiguration({}).workspaceIdentity, undefined)
  const identity = 'sha256:' + 'c'.repeat(64)
  assert.equal(hostConfiguration({BERRY_WORKSPACE_IDENTITY: identity}).workspaceIdentity, identity)
  for (const value of ['', '/data/workspace', '23:5', identity + '\n']) {
    assert.throws(() => hostConfiguration({BERRY_WORKSPACE_IDENTITY: value}), /Invalid host workspace identity/)
  }
})
