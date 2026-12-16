import assert from 'node:assert/strict'
import {mkdtemp, readFile, readdir, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {publishFile} from './publish.ts'

test('competing exports publish one complete private file and clean their staging directories', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-create-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const target = join(directory, 'result')
  const results = await Promise.allSettled(['first', 'second'].map(text => publishFile(target, Buffer.from(text), 'create', t.signal)))
  const index = results.findIndex(result => result.status === 'fulfilled')
  assert.notEqual(index, -1)
  const other = results[1 - index]
  assert.ok(other?.status === 'rejected')
  assert.equal(other.reason.code, 'EEXIST')
  assert.equal(await readFile(target, 'utf8'), index === 0 ? 'first' : 'second')
  if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o077, 0)
  await assert.rejects(publishFile(join(directory, 'cancelled'), Buffer.from('private'), 'create', AbortSignal.abort()), {name: 'AbortError'})
  assert.deepEqual(await readdir(directory), ['result'])
})
