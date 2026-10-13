import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cp, mkdtemp, writeFile, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {projectFingerprint} from '../scripts/check-inputs.ts'

test('check identity follows compiler imports and configuration, not a manually maintained directory list', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-check-inputs-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(join(root, 'new-area'))
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: true}, files: ['entry.ts']}))
  await writeFile(join(root, 'entry.ts'), "import type {Value} from './new-area/value'; export const value: Value = 'ok'")
  await writeFile(join(root, 'new-area/value.ts'), 'export type Value = string')
  const identity = () => projectFingerprint(root, ['tsconfig.json'])
  const initial = identity()
  await writeFile(join(root, 'unrelated.ts'), 'const unrelated: number = "invalid but outside this project"')
  assert.equal(identity(), initial, 'A file outside the compiler project does not repeat this check')
  await writeFile(join(root, 'new-area/value.ts'), 'export type Value = number')
  assert.notEqual(identity(), initial, 'An imported type in a new directory invalidates the check')
  await writeFile(join(root, 'new-area/value.ts'), 'export type Value = string')
  assert.equal(identity(), initial)
  const copy = await mkdtemp(join(tmpdir(), 'berry-check-copy-'))
  t.after(() => rm(copy, {recursive: true, force: true}))
  await cp(root, join(copy, 'nested/source'), {recursive: true})
  assert.equal(projectFingerprint(join(copy, 'nested/source'), ['tsconfig.json']), initial, 'Capture depth is not a compiler input')
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({compilerOptions: {strict: false}, files: ['entry.ts']}))
  assert.notEqual(identity(), initial, 'Compiler options participate')
  await writeFile(join(root, 'tsconfig.json'), '{')
  assert.throws(identity, /Invalid compiler project/)
})
