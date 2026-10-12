import {guardWorkload} from './workload.ts'
import { availableParallelism, tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {join} from 'node:path'
import {testFiles} from './test-files.ts'

await guardWorkload()

const selected = process.argv.slice(2)
const shard = selected[0]?.startsWith('--shard=') ? selected.shift()!.slice('--shard='.length) : process.env.BERRY_TEST_SHARD
if (shard !== undefined) {
  const [index, total] = shard.split('/').map(Number)
  if (!/^[1-9][0-9]*\/[1-9][0-9]*$/.test(shard) || !Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index! > total!)
    throw new Error('Expected --shard=INDEX/TOTAL with 1 <= INDEX <= TOTAL')
}
const maximumWorkers = JSON.parse(readFileSync(new URL('../evals/host/limits.json', import.meta.url), 'utf8')).cpu.maximumWorkers as number
const environment = {...process.env}
// Reuse Node's compilation across test workers and CLI children, never test
// results. The invocation owns only its temporary cache; coverage stays uncached.
if (environment.NODE_V8_COVERAGE || selected.includes('--experimental-test-coverage')
  || process.execArgv.includes('--experimental-test-coverage') || environment.NODE_OPTIONS?.includes('--experimental-test-coverage'))
  environment.NODE_DISABLE_COMPILE_CACHE = '1'
const cache = !environment.NODE_COMPILE_CACHE && environment.NODE_DISABLE_COMPILE_CACHE !== '1'
  ? mkdtempSync(join(tmpdir(), 'berry-test-compile-')) : undefined
if (cache) environment.NODE_COMPILE_CACHE = cache
// TAP retains exitCode/signal for a file-level process failure. The default
// summary can reduce a native crash to the unactionable string "test failed".
try {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-concurrency=${Math.max(1, Math.min(maximumWorkers, Number(process.env.BERRY_WORKLOAD_WORKERS ?? maximumWorkers), availableParallelism() - 1))}`,
    ...(shard ? [`--test-shard=${shard}`] : []),
    ...(selected.length ? selected : testFiles(process.cwd()))], { stdio: 'inherit', env: environment })
  process.exitCode = result.status ?? 1
} finally {if (cache) rmSync(cache, {recursive: true, force: true})}
