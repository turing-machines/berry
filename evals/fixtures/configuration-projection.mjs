import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'

// Compare two source trees through real, private Machine owners. No profile,
// credentials or network is accepted. Payload and source identities must match.
assert.equal(process.argv.length, 4, 'Supply baseline and candidate source directories')
const results = []
for (const [name, root] of [['baseline', process.argv[2]], ['candidate', process.argv[3]]]) {
  const module = path => import(pathToFileURL(resolve(root, path)).href)
  const [{compose}, {MemoryStore}, {MachineConfiguration}, {ComponentManager}, {SystemClock}, {reference}, {address}] = await Promise.all([
    module('composition/compose.ts'), module('adapters/stores/memory.ts'), module('composition/configuration.ts'),
    module('machine/components.ts'), module('adapters/clock/system.ts'), module('machine/memory/reference.ts'), module('machine/memory/value.ts'),
  ])
  const machine = await compose(new MemoryStore(), [], 1)
  try {
    const limits = {calls: 4, steps: 12, concurrency: 1, timeout: 10000}
    const body = await machine.retain('Unselected implementation content. '.repeat(64000))
    const models = await machine.retain({preference: []})
    const declaration = {implementation: 'assembly-v1', models: reference(models), capabilities: [],
      packages: [{id: 'large', package: 'local/large@1', content: reference(body)}], entry: null, permissions: [], limits}
    const source = await machine.retain(declaration)
    await machine.state.set('machine.configuration', 'source', 0, reference(source))
    const configuration = new MachineConfiguration(machine, new ComponentManager(machine.state, []), new SystemClock(), limits, {preference: []}, [])
    let exports = 0, exportBytes = 0
    const exportMachine = machine.export.bind(machine)
    machine.export = async (...args) => {exports++; const bytes = await exportMachine(...args); exportBytes += bytes.length; return bytes}
    const durations = []
    let output
    for (let i = 0; i < 6; i++) {
      const started = performance.now()
      output = await configuration.read(AbortSignal.timeout(10000))
      durations.push(performance.now() - started)
    }
    const result = {name, source, output: address(output), reads: durations.length, durationsMs: durations, exports, exportBytes}
    results.push(result)
    console.log(JSON.stringify(result))
  } finally {await machine.close()}
}
assert.equal(results[0].source, results[1].source)
assert.equal(results[0].output, results[1].output)
assert.equal(results[1].exports, 0)
console.log(JSON.stringify({correctness: 'Identical source and complete configuration output; no candidate export; private MemoryStores; no network or production profile'}))
