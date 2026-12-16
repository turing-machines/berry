// The source launcher opens the same Berry terminal presentation as a packaged run.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const cli = fileURLToPath(new URL('../../cli/main.ts', import.meta.url))
const args = process.argv.slice(2)
const result = spawnSync(process.execPath, [cli, 'run', import.meta.dirname,
  ...(args[0] === '--selftest' ? ['--export', 'selftest', '--json', ...args.slice(1)] : ['--persist', ...args]),
], {stdio: 'inherit'})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
