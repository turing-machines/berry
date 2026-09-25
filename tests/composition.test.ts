import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadRoutines } from '../composition/load.ts'

test('directory loading is shallow, deterministic and rejects symlinks', t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-composition-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const files = join(directory, 'routines')
  mkdirSync(files)
  assert.throws(() => loadRoutines(files), /no Markdown/)
  writeFileSync(join(files, 'z.md'), 'last')
  writeFileSync(join(files, 'a.md'), 'first')
  mkdirSync(join(files, 'nested'))
  writeFileSync(join(files, 'nested', 'ignored.md'), 'nested')
  writeFileSync(join(files, 'ignored.ts'), 'throw new Error("Never import this")')
  assert.deepEqual(loadRoutines(files), ['first', 'last'])
  assert.deepEqual(loadRoutines(join(files, 'z.md')), ['last'])
  symlinkSync(join(files, 'z.md'), join(files, 'linked.md'))
  assert.throws(() => loadRoutines(files), /regular files/)
  assert.throws(() => loadRoutines(join(files, 'linked.md')), /regular file/)
})
