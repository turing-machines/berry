import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSources } from '../composition/load.ts'

test('source loading is recursive, deterministic, retains locations and rejects symlinks', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-composition-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files = join(directory, 'routines')
  mkdirSync(files)
  assert.throws(() => loadSources(files), /no Markdown/)
  writeFileSync(join(files, 'z.md'), 'last')
  writeFileSync(join(files, 'a.md'), 'first')
  mkdirSync(join(files, 'nested'))
  writeFileSync(join(files, 'nested', 'included.md'), 'nested')
  writeFileSync(join(files, 'ignored.ts'), 'throw new Error("Never import this")')
  assert.deepEqual(loadSources(files).map(source => source.content), ['first', 'nested', 'last'])
  assert.deepEqual(loadSources(join(files, 'z.md')), [{ path: join(files, 'z.md'), content: 'last' }])
  symlinkSync(join(files, 'z.md'), join(files, 'linked.md'))
  assert.throws(() => loadSources(files), /regular files/)
  assert.throws(() => loadSources(join(files, 'linked.md')), /regular file/)
})
