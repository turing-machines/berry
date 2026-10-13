import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../../composition/compose.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {retainRequest, readRequest} from '../../machine/models/request.ts'
import {resource, descriptor} from './cloud-model.ts'
import type {Binding} from '../../machine/control/step.ts'

const [mode, path, origin, previous, account, key] = process.argv.slice(2)
if (!['start', 'resume'].includes(mode!) || !path || !origin || !account || !key || !process.send) throw new Error('Missing Cloud recovery witness arguments')
const model = resource(fetch, {origin, identity: account, credential: async () => key, active: mode === 'start'})
const catalog = new ModelCatalog([model])
const main: Binding = {id: 'main', version: 'cloud-recovery-witness-v1', definition: {name: 'main', description: 'Retain and reconcile one real Cloud model binding.'},
  step: ({state, results, memory}) => state === null ? {state: true, consume: [], calls: [{target: descriptor.connection,
    args: retainRequest(model.prepare({instructions: 'Reply through the original Cloud operation.', input: {task: 'Preserve all original input'},
      tools: [], turns: []}, descriptor.defaults), memory!)}]}
    : {state, calls: [], consume: results.map(result => result.id), ...(results[0] ? {result: results[0].outcome} : {})}}
const machine = await compose(path, [...catalog.bindings, main], 1)
try {
  const id = mode === 'start' ? await machine.start('main', null, [descriptor.connection],
    {calls: 8, steps: 8, concurrency: 1, deadline: Date.now() + 120000}) : previous!
  if (mode === 'start') {
    void machine.run(id).catch(error => {process.stderr.write(String(error)); process.exit(1)})
    const deadline = Date.now() + 10000
    while (!machine.inspect(id).calls[0]?.dispatched) {
      if (Date.now() >= deadline) throw new Error('Cloud call was not dispatched')
      await delay(5)
    }
  } else await machine.run(id)
  const view = await machine.details(id), call = view.calls[0]!
  const prepared = await readRequest(await machine.value(call.args!), {get: ref => machine.value(ref)})
  process.send({id, machineId: machine.id, view, prepared, unresolved: machine.unresolvedCalls.length})
  if (mode === 'start') await new Promise(() => {})
} finally {await machine.close(); process.disconnect()}
