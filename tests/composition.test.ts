import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadRoutines } from '../composition/load.ts'
import { compose } from '../composition/compose.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'

test('directory loading is shallow, deterministic, rejects symlinks, and fails before creating runtime state', t => {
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
  const path = join(directory, 'machine.sqlite')
  const source = (name: string) => `---\nname: ${name}\ndescription: Test\nmodel: {provider: test, id: model}\n---\nAnswer.\n`
  assert.throws(() => compose(path, { sources: [source('a'), source('b')], catalog: new ModelCatalog([]) }), /Choose an entry/)
  assert.throws(() => compose(path, { sources: [source('a')], entry: 'missing', catalog: new ModelCatalog([]) }), /Choose an entry/)
  assert.throws(() => compose(path, { sources: [source('a')], catalog: new ModelCatalog([]) }), /No configured model/)
  assert.equal(existsSync(path), false)
})
