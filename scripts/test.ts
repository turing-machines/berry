import { availableParallelism } from 'node:os'
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).filter(entry => entry.name !== 'node_modules').flatMap(entry => entry.isDirectory()
    ? files(`${directory}/${entry.name}`) : entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
}

const selected = process.argv.slice(2)
const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${Math.max(1, Math.min(8, availableParallelism() - 1))}`,
  ...(selected.length ? selected : ['machine', 'adapters', 'components', 'native', 'utils', 'tests'].flatMap(files))], { stdio: 'inherit' })
process.exitCode = result.status ?? 1
