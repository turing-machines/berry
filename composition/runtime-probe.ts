import {RuntimeCompatibility} from './runtime-compatibility.ts'

// Execute this entrypoint from the staged candidate, after releasing the writer.
// No environment loading, host startup, or component construction is performed.
const [path, candidate, expectedHead, ...extra] = process.argv.slice(2)
if (!path || !candidate || extra.length) throw new Error('Usage: runtime-probe.ts <machine.sqlite> <candidate-sha256> [expected-history-head]')
const reader = await RuntimeCompatibility.open(path)
try {process.stdout.write(JSON.stringify(reader.inspect(candidate, expectedHead)) + '\n')}
finally {await reader.close()}
