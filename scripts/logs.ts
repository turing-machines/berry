import {logReport} from '../adapters/log/report.ts'

const args = process.argv.slice(2)
const index = args.indexOf('--execution')
const execution = index < 0 ? undefined : args.splice(index, 2)[1]
try {
  if (index >= 0 && !execution || !args.length || args.some(value => value.startsWith('--'))) {
    throw new Error('Usage: node scripts/logs.ts [--execution <execution-id>] <oldest-log> ... <current-log>')
  }
  console.log(JSON.stringify(await logReport(args, execution), null, 2))
} catch {
  console.error('Log analysis failed. Supply readable JSONL files from one destination, oldest first, with at most 32 files and 256 MiB. Optional: --execution <execution-id>.')
  process.exitCode = 1
}
