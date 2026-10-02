import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSources } from '../composition/load.ts'

test('source loading is recursive, deterministic, retains portable relative module locations and rejects symlinks', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-composition-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files = join(directory, 'routines')
  mkdirSync(files)
  assert.throws(() => loadSources(files), /no routine or module/)
  const named = (name: string) => `---\nname: ${name}\n---\n${name}`
  writeFileSync(join(files, 'z.md'), named('last'))
  writeFileSync(join(files, 'a.md'), named('first'))
  mkdirSync(join(files, 'nested'))
  writeFileSync(join(files, 'nested', 'included.md'), named('nested'))
  writeFileSync(join(files, 'nested', 'math.mjs'), 'export const add = (a,b) => a+b')
  writeFileSync(join(files, 'ignored.ts'), 'throw new Error("Never import this")')
  assert.deepEqual(loadSources(files).map(source => source.path), ['a.md', 'nested/included.md', 'nested/math.mjs', 'z.md'])
  assert.deepEqual(loadSources(files).map(source => source.content), [named('first'), named('nested'), 'export const add = (a,b) => a+b', named('last')])
  assert.deepEqual(loadSources(join(files, 'z.md')), [{ path: 'z.md', content: named('last') }])
  symlinkSync(join(files, 'z.md'), join(files, 'linked.md'))
  assert.throws(() => loadSources(files), /regular files/)
  assert.throws(() => loadSources(join(files, 'linked.md')), /regular file/)
})
