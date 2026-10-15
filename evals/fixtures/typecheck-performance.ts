import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdir, open, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {performance} from 'node:perf_hooks'
import {typecheckCommand} from '../../scripts/check-inputs.ts'

// Run through npm run workload in a prepared task checkout. Every comparison
// checks the actual project; the temporary included source is owned exclusively.
const directory = resolve(process.argv[2] ?? join(tmpdir(), 'berry-typecheck-performance-' + Date.now()))
await mkdir(directory, {recursive: false})
const fixture = 'tests/typecheck-performance-control-' + process.pid + '.ts'
const info = '.build-cache/checks/performance-' + process.pid + '.tsbuildinfo'
const owned = await open(fixture, 'wx')
await owned.close()
const incremental = typecheckCommand('tsconfig.json', info)
const results: {name: string, elapsedMs: number, code: number | null, compilerCheckSeconds: number, compilerTotalSeconds: number}[] = []
async function run(name: string, args: string[], expected: number) {
  const started = performance.now()
  const result = spawnSync(process.execPath, [...args, '--diagnostics'], {encoding: 'utf8', timeout: 30000, maxBuffer: 1048576})
  assert.ifError(result.error)
  const log = result.stdout + result.stderr
  results.push({name, elapsedMs: performance.now() - started, code: result.status,
    compilerCheckSeconds: Number(log.match(/Check time:\s+([\d.]+)s/)?.[1]),
    compilerTotalSeconds: Number(log.match(/Total time:\s+([\d.]+)s/)?.[1])})
  await writeFile(directory + '/' + name + '.txt', log)
  await writeFile(directory + '/compiler-performance.json', JSON.stringify({project: 'tsconfig.json', strictChecksUnchanged: true, results}, null, 2) + '\n')
  assert.equal(result.status, expected)
}
try {
  await run('full-initial', ['node_modules/typescript/bin/tsc', '--noEmit'], 0)
  await run('incremental-initial', incremental, 0)
  await writeFile(fixture, 'export const performanceControl: number = 1\n')
  await run('incremental-small-edit', incremental, 0)
  await run('full-small-edit', ['node_modules/typescript/bin/tsc', '--noEmit'], 0)
  await writeFile(fixture, 'export const performanceControl: number = "invalid"\n')
  await run('incremental-failure', incremental, 1)
  await writeFile(fixture, 'export const performanceControl: number = 2\n')
  await run('incremental-repair', incremental, 0)
  console.log(JSON.stringify({directory, results}))
} finally {
  await rm(fixture, {force: true})
  await rm(info, {force: true})
}
