import {setTimeout as delay} from 'node:timers/promises'
import {writeFile} from 'node:fs/promises'
import {compose} from '../../composition/compose.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {retainRequest, readRequest} from '../../machine/models/request.ts'
import {CloudGeneration} from '../../adapters/models/cloud.ts'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {descriptor, profile, enrollmentId} from '../../tests/fixtures/cloud-model.ts'
import type {Binding} from '../../machine/control/step.ts'

const [mode, path, origin, previous, artifact] = process.argv.slice(2)
if (!['start', 'resume'].includes(mode!) || !path || !origin || !artifact || !process.send) throw new Error('Missing isolated stream witness arguments')
const described = {...descriptor, interaction: 'stream' as const, input_modalities: ['text', 'image'],
  port: {input: false, output: true, limits: {messages: 16384, bytes: 2097152, pending: 1}}}
const model = new CloudGeneration(described, {...profile, profile: 'berry-cloud-responses-stream-v1'},
  new GatewayClient(origin, enrollmentId, async () => 'x'.repeat(43)), {identity: 'isolated-stream-account'}, mode === 'start')
const catalog = new ModelCatalog([model])
const main: Binding = {id: 'main', version: 'cloud-stream-recovery-v1', definition: {name: 'main', description: 'Retain one Cloud streaming call through process loss.'},
  step: ({state, results, memory}) => state === null ? {state: true, consume: [], calls: [{target: descriptor.connection,
    args: retainRequest(model.prepare({instructions: 'Preserve original input.', input: 'Controlled recovery.', tools: [], turns: []}, descriptor.defaults), memory!)}]}
    : {state, calls: [], consume: results.map(result => result.id), ...(results[0] ? {result: results[0].outcome} : {})}}
const machine = await compose(path, [...catalog.bindings, main], 1)
try {
  const id = mode === 'start' ? await machine.start('main', null, [descriptor.connection],
    {calls: 8, steps: 8, concurrency: 1, deadline: Date.now() + 120000}) : previous!
  if (mode === 'start') {
    void machine.run(id).catch(error => {process.stderr.write(String(error)); process.exit(1)})
    const deadline = Date.now() + 15000
    while (!Object.values(machine.inspect(id).ports).some(port => port.records.some(record => record.direction === 'output'))) {
      if (Date.now() >= deadline) throw new Error('No streamed message was retained')
      await delay(5)
    }
  } else await machine.run(id)
  const view = machine.inspect(id), call = view.calls[0]!
  const prepared = await readRequest(await machine.value(call.args!), {get: ref => machine.value(ref)})
  const messages = await Promise.all(Object.values(view.ports).flatMap(port => port.records.filter(record => record.direction === 'output'))
    .map(async record => ({id: record.id, content: await machine.value(record.content)})))
  await writeFile(artifact, await machine.export())
  process.send({id, machineId: machine.id, view, prepared, messages, unresolved: machine.unresolvedCalls.length})
  if (mode === 'start') await new Promise(() => {})
} finally {await machine.close(); process.disconnect()}
