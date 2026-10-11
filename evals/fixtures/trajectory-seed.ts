import {modelDefaults} from '../../composition/model-defaults.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {History} from '../../machine/history/history.ts'
import {eventJson, type Event} from '../../machine/control/events.ts'
import {address, encode, type Json} from '../../machine/memory/value.ts'
import {Retained} from '../../machine/memory/retained.ts'
import {retainDocument} from '../../machine/memory/document.ts'
import {retainRequest} from '../../machine/models/request.ts'
import {readTrajectory, retainTrajectory, type TrajectoryView} from '../../machine/context/trajectory.ts'
import {Context} from '../../machine/context/context.ts'
import {targetOf} from '../../machine/control/step.ts'
import type {GenerationResult} from '../../machine/models/generation.ts'
import {models} from '../../composition/models.ts'

// Fixture construction runs in a separate process so its graph and journal buffers
// cannot inflate the measured owner's heap or garbage-collection time.
const [directory, count] = process.argv.slice(2)
const requested = Number(count)
assert.ok(directory && Number.isSafeInteger(requested) && requested >= 100 && requested <= 100000)
const turns = Math.ceil(requested / 5), path = join(directory, 'machine.sqlite')
await mkdir(join(directory, 'workspace'), {recursive: true})
await writeFile(join(directory, 'workspace', 'owned.txt'), 'Reset must remove the isolated workspace.')
const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'controlled-fixture'},
  async () => {throw new Error('The retained fixture must not dispatch inference')}, [modelDefaults.generation.request])
const model = catalog.resolve({select: {operation: 'generation', interaction: 'request'}, max_output_tokens: 128},
  {operation: 'generation', tools: false, structured_output: false})
const modelTarget = targetOf(catalog.bindings.find(binding => binding.id === model.descriptor.connection)!)
const memory = new MemoryStore(), history = await History.open(memory, () => 'trajectory-stress')
const target = {id: 'fixture', version: 'trajectory', kind: 'step' as const,
  definition: {name: 'fixture', description: 'Completed model trajectory fixture'},
  port: {input: true, output: true, limits: {messages: turns + 1, bytes: 1000000000, pending: 1}}}
const id = 'trajectory', reader = {get: (ref: string) => history.value(ref)}
const composition: Json = {instructions: 'Retain the complete task evidence. '.repeat(512), tools: [], resources: model.descriptor}
const instructions = (composition as {instructions: string}).instructions
let view: TrajectoryView | undefined, context = new Context(), logicalRequestBytes = 0
let lastRequest = '', expectedRequest: Json = null
const start = performance.now()
await history.commit(history.revision, [eventJson({type: 'execution.started', executionId: id, rootId: id, parentCallId: null,
  target, input: null, permissions: [modelTarget.id], limits: {calls: turns + 1, steps: turns * 3, concurrency: 1, deadline: 2000000000000}, at: 1})])
for (let index = 0; index < turns; index++) {
  const payload = `${index}:` + 'exact evidence '.repeat(73)
  const messages = [{id: `input-${index}`, content: payload}]
  const scope = new Retained(reader.get, ref => history.has(ref), view ? [view.root.$ref] : [])
  const request = model.generation.prepare(context.compile({instructions, messages, tools: []}), model.settings)
  logicalRequestBytes += Buffer.byteLength(encode(request))
  const args = retainRequest(request, scope.memory)
  const contextRoot = retainTrajectory(context.state, view, scope.memory)
  const state = {context: contextRoot, data: retainDocument({phase: 'generation', composition, pending: null,
    summaryUntil: null, messages}, scope.memory)}
  const callId = `call-${index}`, argsRef = address(args)
  const planned: Event = {type: 'execution.stepped', executionId: id, at: index * 6 + 2, state: address(state), consume: [], calls: [
    {id: callId, target: modelTarget, args: argsRef, childId: null, dispatched: false, outcome: null},
  ]}
  await history.commit(history.revision, [eventJson(planned)], [...scope.values, args, state])
  await history.commit(history.revision, [eventJson({type: 'call.dispatched', executionId: id, callId, at: index * 6 + 3})])
  const response: GenerationResult = {status: 'completed', text: payload, calls: [],
    continuation: {role: 'assistant', content: payload}, usage: {prompt_tokens: 1000, completion_tokens: 10}, metadata: null}
  const outcome = {status: 'completed' as const, content: response}
  await history.commit(history.revision, [eventJson({type: 'call.completed', executionId: id, callId, at: index * 6 + 4, outcome, observed: true})], [outcome])
  context = context.append({id: callId, response, results: [], messages})
  if (context.length > 8) context = context.select({start: context.length - 8, summary: 'Earlier fixture exchanges remain in History.'}).portable()
  const completed = new Retained(reader.get, ref => history.has(ref), [contextRoot.$ref])
  const nextRoot = retainTrajectory(context.state, view, completed.memory)
  const nextState = {context: nextRoot, data: retainDocument({phase: 'waiting', composition, pending: null, summaryUntil: null, messages: []}, completed.memory)}
  await history.commit(history.revision, [eventJson({type: 'execution.stepped', executionId: id, at: index * 6 + 5,
    state: address(nextState), consume: [callId], calls: [], wait: true})], [...completed.values, nextState])
  await history.commit(history.revision, [eventJson({type: 'port.message', executionId: id, portId: id, at: index * 6 + 6,
    message: {sequence: index + 1, id: `message-${index}`, direction: 'output', kind: 'message', content: address(payload)}})], [payload])
  view = await readTrajectory(nextRoot, reader)
  context = new Context(view.context)
  lastRequest = argsRef
  expectedRequest = request
}
const outcome = {status: 'completed' as const, content: 'All fixture decisions are complete.'}
await history.commit(history.revision, [eventJson({type: 'execution.completed', executionId: id, at: turns * 6 + 9, outcome})], [outcome])
const values = history.commits.reduce((total, commit) => total + commit.values.length, 0)
const records = history.revision, seedMs = performance.now() - start
const store = new FileStore(path)
try { await store.initialize((await Array.fromAsync(memory.read())).map((record, sequence) => ({sequence, record}))) }
finally {await store.close(); await history.close()}
await writeFile(join(directory, 'seed.json'), JSON.stringify({records, turns, values, seedMs, logicalRequestBytes, root: view!.root, lastRequest, expectedRequest}))
