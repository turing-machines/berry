import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

/**
 * The reference files are documentation that RUNS. This suite is what
 * keeps them honest: every one of them must execute cleanly and print
 * something for each of its numbered sections. A reference that has
 * quietly stopped working is worse than no reference, because it is still
 * being read.
 */

const here = import.meta.dirname
const files = readdirSync(here)
  .filter((f) => /^\d\d-.*\.js$/.test(f))
  .sort()

test('every reference file exists and is numbered contiguously', () => {
  assert.deepEqual(
    files.map((f) => f.slice(0, 2)),
    ['01', '02', '03', '04', '05', '06', '07', '08'],
  )
})

for (const file of files)
  test(`${file} runs and demonstrates every section it claims`, () => {
    const output = execFileSync(process.execPath, [join(here, file)], { encoding: 'utf8' })
    assert.ok(output.length > 0, 'a reference must print its demonstration')

    // Each file's banner numbers its sections; each section must speak.
    const source = readFileSync(join(here, file), 'utf8')
    const banner = source.slice(0, source.indexOf('*/'))
    const claimed = [...banner.matchAll(/^\s\*\s*(\d+)\s{2}/gm)].map((m) => Number(m[1]))
    const printed = new Set([...output.matchAll(/^(\d+)\./gm)].map((m) => Number(m[1])))
    const silent = claimed.filter((n) => !printed.has(n))
    assert.deepEqual(silent, [], `${file}: sections claimed in the banner but never demonstrated: ${silent}`)
  })

test('the runnable references import nothing outside node: builtins and this tree', () => {
  // Comments are stripped first: these files QUOTE import statements as
  // teaching examples ("import cjs from 'pkg'"), and a scanner that reads
  // prose as code is exactly the kind of false positive that gets a check
  // disabled a week later.
  const code = (src) => src.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
  for (const file of files) {
    const src = code(readFileSync(join(here, file), 'utf8'))
    const specifiers = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
    const foreign = specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('.') && !s.startsWith('#'))
    assert.deepEqual(foreign, [], `${file} must stay dependency-free (found: ${foreign})`)
  }
})

test('09-naming-and-comments.md is prose, and is listed in the README', () => {
  const readme = readFileSync(join(here, 'README.md'), 'utf8')
  for (const f of [...files, '09-naming-and-comments.md'])
    assert.ok(readme.includes(f), `${f} must be listed in the reference README`)
})
