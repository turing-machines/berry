import {ControlledGeneration} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Binding} from '../machine/control/step.ts'
import {Services} from '../machine/services.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {setup, limits, flush} from './helpers.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'fixture', id: 'fixture', operation: 'generation',
  interaction: 'request', input_modalities: ['text'], output_modalities: ['text'], tools: true, structured_output: true,
  context_length: 16384, max_output_tokens: 512, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 512}, pricing: null, source: 'fixture', observed_at: '2026-09-29'}
const response = (calls: GenerationResult['calls'] = []): GenerationResult => ({status: calls.length ? 'tool_calls' : 'completed',
  text: calls.length ? '' : 'Observed', calls, usage: {prompt_tokens: 20, completion_tokens: 4}, continuation: null, metadata: null})

async function idle(control: Awaited<ReturnType<typeof setup>>['control'], id: string) {
  for (let n = 0; n < 100; n++) {
    await control.pump()
    if (control.view(id).waitingInput && !control.view(id).ports[id]!.pending.length && !control.view(id).calls.some(call => !call.outcome)) return
    await flush()
  }
  throw new Error('Conversation did not reach idle')
}

test('model observes its service owner, preserves receipts across restart and filters narrowed grants', async t => {
  let services: Services, reads = 0, starts = 0
  const inputs: GenerationInput[] = []
  const start: Binding = {id: 'start_resource', version: '1', tool: {
    definition: {name: 'start_resource', description: 'Start a resource', output: {}},
    observe: id => services.observe(id),
    execute: async (_, call) => ({isError: false, content: await services.start('Mine', 'process', {secret: 'do-not-inject'}, call.id)}),
  }}
  const stop: Binding = {id: 'stop_resource', version: '1', tool: {
    definition: {name: 'stop_resource', description: 'Stop a resource', output: {}},
    execute: async args => ({isError: false, content: await services.stop(args as string)}),
  }}
  const model: Generation = {definition: {name: 'generate', description: 'Observe state', input: {type: 'object'}, output: {type: 'object'}}, prepare: input => input,
    execute: async args => {
      const input = args as GenerationInput
      inputs.push(input)
      const resources = input.observation!.execution!.resources
      if (inputs.length === 1) return {isError: false, content: response([{id: 'start', name: 'start_resource'}])}
      if (inputs.length === 2) {
        assert.equal(resources.length, 1)
        const value = resources[0]!.value as {id: string; status: string}
        assert.equal(value.status, 'running')
        assert.equal(JSON.stringify(resources).includes('do-not-inject'), false)
        assert.equal(JSON.stringify(resources).includes('Stranger'), false)
        return {isError: false, content: response([{id: 'stop', name: 'stop_resource', args: value.id}])}
      }
      if (inputs.length < 5) assert.equal((resources[0]!.value as {status: string}).status, 'stopped')
      else assert.deepEqual(resources, [], 'narrowed grants must remove prior resource visibility')
      return {isError: false, content: response()}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'})])
  const definition = parseRoutine('---\nname: main\ndescription: Observation witness\nmodel: {provider: fixture, id: fixture}\ntools: [start_resource, stop_resource]\nconversation: true\nport: {input: true, output: true, limits: {messages: 32, bytes: 16384, pending: 4}}\n---\nWork.')
  const routine = composeRoutines([definition], catalog, [start, stop], ['model', 'start_resource', 'stop_resource']).routines[0]!
  const bindings = [...catalog.bindings, start, stop, routine.binding]
  const first = await setup(bindings)
  const driver = {name: 'process', version: '1',
    validate: async () => {}, start: async () => {starts++; return {read: () => {reads++; return {private: 'stdout'}}, close: async () => {}}}}
  services = new Services(new State(first.history), [driver], clock)
  t.after(async () => {await services.close(); await first.control.close()})
  await services.start('Stranger', 'process', {}, 'unrelated')
  const id = await first.control.start('main', 'Task', routine.permissions, limits)
  await idle(first.control, id)
  assert.equal(inputs.length, 3)
  assert.equal(reads, 0, 'automatic observation must not probe live handles')
  assert.equal(starts, 2)
  assert.deepEqual(inputs[2]!.observation!.context.last_reported_usage,
    {input_tokens: 20, output_tokens: 4, reasoning_tokens: null})
  assert.equal(inputs[2]!.observation!.execution!.execution, id)
  assert.deepEqual(inputs[2]!.turns[0]!.observation, inputs[0]!.observation)
  await first.control.cancel(id)
  await services.close()
  const store = new MemoryStore(await Array.fromAsync(first.store.read()))
  await first.control.close()
  const second = await setup(bindings, store)
  t.after(() => second.control.close())
  services = new Services(new State(second.history), [driver], clock); await services.open()
  second.clock.time = 2000
  const next = await second.control.resume(id, limits)
  await second.control.send(next, {id: 'continue', content: 'Continue'})
  await idle(second.control, next)
  assert.equal(inputs[3]!.observation!.execution!.execution, next)
  assert.equal(inputs[3]!.observation!.execution!.at, 2000)
  assert.deepEqual(inputs[3]!.turns[0]!.observation, inputs[0]!.observation)
  await second.control.cancel(next)
  const narrowed = await second.control.resume(next, limits, ['model'])
  await second.control.send(narrowed, {id: 'narrowed', content: 'Report'})
  await idle(second.control, narrowed)
  assert.equal(inputs.length, 5)
  assert.equal(starts, 3, 'Only Services restarts the unrelated running service once; observing and resuming launch nothing')
  assert.equal(reads, 0)
})

test('a failing resource observer is unknown and cannot leak its exception or stop execution', async t => {
  for (const broken of [() => {throw new Error('SECRET')}, () => ({text: 'x'.repeat(3000)})]) {
    const resource: Binding = {id: 'resource', version: '1', tool: {definition: {name: 'resource', description: 'Resource', output: {}},
      observe: broken, execute: async () => ({isError: false, content: null})}}
    const main: Binding = {id: 'main', version: '1', definition: {name: 'main', description: 'Read runtime facts', output: {}},
      step: ({state, results, observation}) => state === null ? {state: true, consume: [], calls: [{target: 'resource'}]}
        : {state, consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: observation!}}}
    const {control} = await setup([resource, main]); t.after(() => control.close())
    const result = await control.run(await control.start('main', undefined, ['resource'], limits))
    assert.equal(result.status, 'completed')
    assert.match(JSON.stringify(result.content), /Resource observation unavailable/)
    assert.equal(JSON.stringify(result.content).includes('SECRET'), false)
  }
})
