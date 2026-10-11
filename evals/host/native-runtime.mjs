// Bounded standard-library-only witness for native crashes. Run through the
// workload guard, optionally under a debugger. No injected signal handler,
// network, Berry imports, test runner, workers, or native addons participate.
import {isPromise} from 'node:util/types'

const rounds = Number(process.argv[2] ?? 3000)
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20000) {
  throw new Error('Expected 1..20000 rounds')
}
console.log(JSON.stringify({event: 'start', pid: process.pid, node: process.version,
  v8: process.versions.v8, execArgv: process.execArgv, rounds}))
const encoder = new TextEncoder()
let count = 0
for (let round = 0; round < rounds; round++) {
  const result = await import('data:text/javascript,export const value=' + round % 64)
  for (let index = 0; index < 1000; index++) {
    const bytes = encoder.encode('native-boundary-' + count++)
    if (bytes.length < 16 || isPromise(result) || result.value !== round % 64) {
      throw new Error('Unexpected standard-library result')
    }
  }
}
console.log(JSON.stringify({event: 'complete', count}))
