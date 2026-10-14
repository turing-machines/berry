import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {cp, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {typecheckCommand} from '../scripts/check-inputs.ts'

const compiler = resolve('node_modules/typescript/bin/tsc')
const configuration = {compilerOptions: {strict: true, types: [], lib: ['ES2024']}, include: ['*.ts']}
const check = (root: string) => {
  const [, ...args] = typecheckCommand('tsconfig.json', '.build-cache/checks/types.tsbuildinfo')
  const result = spawnSync(process.execPath, [compiler, ...args], {cwd: root, encoding: 'utf8', timeout: 30000})
  assert.ifError(result.error)
  return {code: result.status, output: result.stdout + result.stderr}
}

test('incremental checking retains failures and follows dependency, inventory and configuration changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-incremental-types-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify(configuration))
  await writeFile(join(root, 'value.ts'), 'export type Value = string\n')
  await writeFile(join(root, 'entry.ts'), "import type {Value} from './value'; export const value: Value = 'ok'\n")
  assert.equal(check(root).code, 0)
  const value = join(root, 'value.ts'), before = await stat(value)
  await writeFile(value, 'export type Value = number\n')
  await utimes(value, before.atime, before.mtime)
  const failed = check(root)
  assert.equal(failed.code, 1)
  assert.match(failed.output, /entry.ts.*TS2322/)
  assert.equal(check(root).output, failed.output, 'An unchanged failing project must retain its diagnostic')
  await writeFile(value, 'export type Value = string\n')
  assert.equal(check(root).code, 0)
  await writeFile(join(root, 'added.ts'), 'export const added: number = "invalid"\n')
  assert.equal(check(root).code, 1, 'A newly included source is checked')
  await rm(join(root, 'added.ts'))
  assert.equal(check(root).code, 0)
  await writeFile(join(root, 'loose.ts'), 'export function loose(value) {return value}\n')
  assert.equal(check(root).code, 1)
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({...configuration, compilerOptions: {...configuration.compilerOptions, strict: false}}))
  assert.equal(check(root).code, 0, 'Compiler options are re-evaluated')
  await rm(value)
  assert.match(check(root).output, /TS2307/, 'Deleted dependencies cannot retain their old type')
})

test('a relocated build-info file cannot hide changed dependencies or mutate its donor', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-incremental-relocate-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const first = join(directory, 'first'), second = join(directory, 'deeper/second')
  await mkdir(first)
  await writeFile(join(first, 'tsconfig.json'), JSON.stringify(configuration))
  await writeFile(join(first, 'value.ts'), 'export type Value = string\n')
  await writeFile(join(first, 'entry.ts'), "import type {Value} from './value'; export const value: Value = 'ok'\n")
  assert.equal(check(first).code, 0)
  const info = '.build-cache/checks/types.tsbuildinfo', original = await readFile(join(first, info))
  await cp(first, second, {recursive: true})
  await writeFile(join(second, 'value.ts'), 'export type Value = number\n')
  assert.match(check(second).output, /TS2322/, 'A captured compiler graph still validates current bytes')
  assert.deepEqual(await readFile(join(first, info)), original)
  assert.equal(check(first).code, 0)
})
