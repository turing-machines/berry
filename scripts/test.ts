import {guardWorkload} from './workload.ts'
import { availableParallelism } from 'node:os'
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

await guardWorkload()

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.name !== 'node_modules').flatMap(entry => entry.isDirectory()
    ? files(`${directory}/${entry.name}`) : entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
}

const selected = process.argv.slice(2)
// TAP retains exitCode/signal for a file-level process failure. The default
// summary can reduce a native crash to the unactionable string "test failed".
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-concurrency=${Math.max(1, Math.min(8, Number(process.env.BERRY_WORKLOAD_WORKERS ?? 8), availableParallelism() - 1))}`,
  ...(selected.length ? selected : ['machine', 'adapters', 'components', 'native', 'utils', 'tests'].flatMap(files))], { stdio: 'inherit' })
process.exitCode = result.status ?? 1
