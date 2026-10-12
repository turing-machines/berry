import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {ModelState} from '../machine/models/state.ts'
import {contextTool} from '../composition/context.ts'
import {UIResponses} from '../composition/ui-responses.ts'
import {setup, limits} from './helpers.ts'

// An independent execution implementation: no native sources, compiler, loader,
// ModelRoutine or native state shape participates in these integration witnesses.
test('another implementation exposes frozen caller context without exposing its private state', async t => {
  let machine: Machine
  const reader = contextTool({atCall: id => machine.queries.atCall(id), value: ref => machine.value(ref),
    describeState: view => machine.describeState(view)})
  const parent: Binding = {id: 'parent', version: '1', definition: {name: 'parent', description: 'Independent caller'},
    describeState(state): ModelState {
      assert.ok(Array.isArray(state))
      return {context: {turns: [], pending: {id: 'public-turn', response: {text: String(state[0]), calls: []}}}}
    },
    step: ({state, results}) => state === null
      ? {state: ['original decision', 'private continuation'], consume: [], calls: [{target: 'child'}]}
      : {state: ['later decision', 'another private continuation'], consume: results.map(item => item.id), calls: [], result: results[0]!.outcome},
  }
  const child: Binding = {id: 'child', version: '1', definition: {name: 'child', description: 'Read caller'},
    step: ({state, results}) => state === null
      ? {state: true, consume: [], calls: [{target: reader.id, args: {}}]}
      : {state, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome},
  }
  const bindings = [parent, child, reader], f = await setup(bindings)
  machine = new Machine(f.control)
  t.after(() => machine.close())
  const id = await machine.start(parent.id, {goal: 'Keep the original request'}, ['child', reader.id], limits)
  const result = await machine.run(id)
  assert.equal(result.status, 'completed')
  const content = result.content as any
  assert.equal(content.pending.response.text, 'original decision')
  assert.deepEqual(content.input, {goal: 'Keep the original request'})
  assert.ok(!JSON.stringify(content).includes('private continuation'))
  assert.equal((await machine.describeState(machine.inspect(id)) as any).context.pending.response.text, 'later decision')
  const call = machine.executions.flatMap(view => view.calls).find(call => call.target?.id === reader.id)!
  const revision = machine.revision
  assert.ok('tool' in reader)
  assert.deepEqual(await reader.tool.execute({}, {id: call.id, signal: new AbortController().signal}), {isError: false, content})
  assert.equal(machine.revision, revision, 'Inspection must not record or repeat work')
  const history = await machine.export()
  await machine.close()
  const reopened = await History.open(new MemoryStore(), () => 'unused', {bundle: history})
  machine = new Machine(await Control.open(reopened, new Bindings(bindings), f.clock, 4))
  assert.deepEqual(await reader.tool.execute({}, {id: call.id, signal: new AbortController().signal}), {isError: false, content})
})

test('model UI provenance follows a different implementation and the accepted transfer position', async t => {
  const port = {input: false, output: true, limits: {messages: 32, bytes: 32768, pending: 1}}
  const capability: Binding = {id: "machine.ui.publish", version: '1', tool: {definition: {name: "machine.ui.publish", description: 'UI contract'},
    async execute() {throw new Error('Inspection must not execute UI Tools')}}}
  const text = 'An independently produced interface.'
  const model: Binding = {id: 'model', version: '1', port, tool: {definition: {name: 'generate', description: 'Controlled model'},
    async execute(_args, call) {
      await call.port!.emit({id: 'fragment', kind: 'message', content: text})
      return {isError: false, content: {status: 'completed', text, calls: [], continuation: 'private model data', usage: null, metadata: null}}
    }}}
  const producer: Binding = {id: 'producer', version: '1', port, definition: {name: 'producer', description: 'Another language'},
    describeState(state): ModelState {
      assert.equal(state, 'awaiting model')
      return {generation: {connection: model.id, tools: [targetOf(capability)]}}
    },
    step: ({state, results}) => state === null
      ? {state: 'awaiting model', consume: [], calls: [{target: model.id, output: true}]}
      : {state: 'finished', consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: text}},
  }
  const entry: Binding = {id: 'entry', version: '1', port, definition: {name: 'entry', description: 'Transfer into the producer'},
    step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: null}, next: {target: producer.id}}),
  }
  const f = await setup([entry, producer, capability, model]), machine = new Machine(f.control)
  t.after(() => machine.close())
  const id = await machine.start(entry.id, undefined, [producer.id, model.id, capability.id], limits)
  assert.equal((await machine.run(id)).status, 'completed')
  const record = (await machine.read(id)).records.find(record => record.content === text)!
  assert.ok(record)
  const source = {executionId: id, recordId: record.id}
  const observed = await new UIResponses(machine, targetOf(capability)).read(source)
  assert.equal(observed.text, text)
  assert.equal(observed.complete, true)
  assert.equal(observed.available, true)
  assert.equal(observed.owner, id)
  assert.deepEqual(observed.targets, [targetOf(capability)])
  const replaced = await new UIResponses(machine, {...targetOf(capability), version: '2'}).read(source)
  assert.equal(replaced.available, false, 'Historical output must not acquire replacement capability')
  const accepted = await machine.queries.atCall(machine.inspect(id).calls[0]!.id)
  assert.equal(accepted.target.id, entry.id)
  assert.equal(accepted.position?.target.id, producer.id)
  await assert.rejects(machine.describeState({...accepted, position: {...accepted.position!, target: {...accepted.position!.target, version: '2'}}}),
    /unavailable or changed/)
})

test('opaque executors do not accidentally acquire model context', async t => {
  const plain: Binding = {id: 'plain', version: '1', definition: {name: 'plain', description: 'No projection'},
    step: () => ({state: {context: 'private'}, consume: [], calls: [], result: {status: 'completed', content: null}})}
  const f = await setup([plain]), machine = new Machine(f.control)
  t.after(() => machine.close())
  const id = await machine.start(plain.id, undefined, [], limits)
  await machine.run(id)
  await assert.rejects(machine.describeState(machine.inspect(id)), /no public state description/)
})
