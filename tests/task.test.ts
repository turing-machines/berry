import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {after, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JavaScript} from '../adapters/code/javascript.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Json} from '../machine/memory/value.ts'
import {compose} from '../composition/compose.ts'
import {developmentAccess, Development} from '../composition/development.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine, parseSource} from '../native/parse.ts'
import {setup, flush, limits, tool} from './helpers.ts'
import {taskSources, taskDefinitions, taskCatalog, classified} from './fixtures/task.ts'
import {models} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

const code = new JavaScript()
after(() => code.close())
const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'controlled', id: 'task', operation: 'generation',
  interaction: 'request', input_modalities: ['text'], output_modalities: ['text'], tools: true, structured_output: true,
  context_length: 100000, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 1000}, pricing: null, source: 'Controlled task behavior', observed_at: '2026-09-30'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})
const workerTool: typeof tool = (execute, id) => ({...tool(execute, id), port: {input: false, output: true, limits: {messages: 1024, bytes: 4194304, pending: 16}}})
const progress = (goal: string) => ({report: {summary: goal}, problems: [], evidence: [], carry: {}, blocked: false})
const generation = (respond: (input: GenerationInput) => GenerationResult): Generation => ({
  definition: {name: 'generate', description: 'Controlled generation'}, prepare: input => input,
  async execute(input) {return {isError: false, content: respond(input as GenerationInput)}},
})

test('general task performs real tool work, retains exact goals and observations, then follows classifier feedback', async t => {
  let writes = 0, stages = 0, stored: Json = null
  const checked: any[] = []
  const choices = taskCatalog(input => {
    checked.push(input)
    assert.equal(input.request.goal, 'Retain exactly 42 and verify it.')
    assert.equal(input.progress.evidence.length, checked.length)
    assert.equal(input.progress.carry, undefined, 'Opaque worker state is not repeated as classification evidence')
    return {decision: checked.length === 1 ? 'continue' : 'completed', reason: checked.length === 1 ? 'missing_verification' : 'goal_met'}
  })
  const model = generation(input => {
    const state = input.input as any
    assert.equal(state.goal, 'Retain exactly 42 and verify it.')
    if (!input.turns.length) {
      stages++
      if (stages === 2) {
        assert.equal(state.report.summary, 'Value saved; verification remains.')
        assert.equal(state.review.reason, 'missing_verification')
      }
      return {...answer('Working'), status: 'tool_calls', calls: [{id: 'effect', name: stages === 1 ? 'save' : 'read', args: stages === 1 ? 42 : null}]}
    }
    return answer(JSON.stringify({summary: stages === 1 ? 'Value saved; verification remains.' : 'Read back 42.',
      deliverable: 42, remaining: stages === 1 ? ['Read the stored value.'] : [], blockers: []}))
  })
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'}), choices.resolve({select: {operation: 'classification'}}, {operation: 'classification'}).resource])
  const effects = [tool(async input => {writes++; stored = input as Json; return {isError: false, content: {saved: true}}}, 'save'),
    tool(async () => ({isError: false, content: stored}), 'read')]
  const grants = ['model', 'task_classifier', 'save', 'read', "machine.execution.observe"]
  const machine = await compose(new MemoryStore(), machine => [...catalog.bindings, ...effects,
    ...new Development(developmentAccess(machine), grants, {calls: 100, steps: 200, concurrency: 2, timeout: 30000}, new SystemClock()).bindings], 2,
    {load: compositionLoader(catalog, grants, code)})
  t.after(() => machine.close())
  const work = parseSource(readFileSync('bundles/task/work.md', 'utf8'))
  assert.ok('model' in work)
  const sources = [...taskSources(), {path: 'task/execute.md', content: readFileSync('bundles/task/execute.md', 'utf8')},
    {path: 'work.md', content: readFileSync('bundles/task/work.md', 'utf8')
      .replace(/tools:\n[\s\S]*?\n---\n/, 'tools:\n  - save\n  - read\n---\n').replace('{{environment}}', '').replace('{{machine_environment}}', '')}]
  const root = await machine.prepare(buildComposition(sources, 'task', [], ['save', 'read', "machine.execution.observe"]), grants)
  const id = await machine.invoke(root, 'task', {goal: 'Retain exactly 42 and verify it.'}, {calls: 100, steps: 200, concurrency: 2, deadline: Date.now() + 30000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any
  assert.equal(result.status, 'completed')
  assert.equal(result.rounds, 2)
  assert.equal(result.report.deliverable, 42)
  assert.equal(writes, 1, 'Continuing a task must not repeat a completed effect')
  const calls = checked[1].progress.evidence.flatMap((item: any) => item.calls)
  assert.deepEqual(calls.filter((item: any) => item.name === 'save' || item.name === 'read').map((item: any) => item.outcome.content), [{saved: true}, 42])
  assert.ok(result.work.every((item: any) => machine.inspect(item.executionId).parentCallId === item.callId))
  const feed = await machine.read(id)
  assert.ok(JSON.stringify(feed.records).includes('Value saved; verification remains.'))
  assert.ok(JSON.stringify(feed.records).includes('Read back 42.'))
  assert.equal(machine.selections.length, 0, 'Tasks do not install themselves or create launcher entries')
})

// Original failure: the check of a long task received every raw call payload of
// every stage; at 115,172 bytes a local estimate refused it and the task stopped.
test('a long task whose observations grow past the old classifier limit still receives every completion check', async t => {
  const page = 'Observed line of a large file.\n'.repeat(1300), stages = 6
  let started = 0
  const checks: {bytes: number; evidence: any[]}[] = []
  const jev = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    checks.push({bytes: Buffer.byteLength(String(init?.body)), evidence: body.state.input.progress.evidence})
    const done = checks.length === stages
    const {answers} = classified(body, {decision: done ? 'completed' : 'continue', reason: done ? 'goal_met' : 'missing_verification'}).content as any
    return Response.json({model: 'typesafe/jev-1.13', answers, usage: {input_tokens: 100, output_tokens: 0}})
  }, ['openrouter-jev']).resolve({select: {operation: 'classification'}}, {operation: 'classification'})
  const model = generation(input => {
    if (input.turns.length) return answer(JSON.stringify({summary: `Stage ${started} read three parts.`, deliverable: {parts: 3}, remaining: [], blockers: []}))
    started++
    return {...answer('Reading'), status: 'tool_calls', calls: [1, 2, 3].map(part => ({id: 'part-' + part, name: 'read', args: {part}}))}
  })
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, model, {identity: 'controlled-model'}), jev.resource])
  const grants = ['model', 'openrouter-jev', 'read', "machine.execution.observe"]
  const machine = await compose(new MemoryStore(), machine => [...catalog.bindings, tool(async () => ({isError: false, content: page}), 'read'),
    ...new Development(developmentAccess(machine), grants, {calls: 200, steps: 400, concurrency: 2, timeout: 30000}, new SystemClock()).bindings], 2,
    {load: compositionLoader(catalog, grants, code)})
  t.after(() => machine.close())
  const sources = [...taskSources(), {path: 'task/execute.md', content: readFileSync('bundles/task/execute.md', 'utf8')},
    {path: 'work.md', content: readFileSync('bundles/task/work.md', 'utf8')
      .replace(/tools:\n[\s\S]*?\n---\n/, 'tools:\n  - read\n---\n').replace('{{environment}}', '').replace('{{machine_environment}}', '')}]
  const root = await machine.prepare(buildComposition(sources, 'task', [], ['read', "machine.execution.observe"]), grants)
  const id = await machine.invoke(root, 'task', {goal: 'Read every part and verify it.'}, {calls: 200, steps: 400, concurrency: 2, deadline: Date.now() + 60000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome).slice(0, 500))
  assert.equal((outcome.content as any).status, 'completed')
  assert.equal((outcome.content as any).rounds, stages)
  assert.ok(3 * Buffer.byteLength(page) > 115172, 'One stage alone observes more than the refused request')
  assert.equal(checks.length, stages, 'Every stage reached the provider for its completion check')
  for (const check of checks) assert.ok(JSON.stringify(check.evidence).length < 48000 + 200 * stages)
  assert.ok(checks.at(-1)!.bytes < checks[0]!.bytes + 48000 + 1000 * stages, 'The check input does not grow with the work')
  const last = checks.at(-1)!.evidence
  assert.equal(last.length, stages)
  const newest = last.at(-1).calls.filter((call: any) => call.name === 'read')
  assert.equal(newest.length, 3)
  for (const call of newest) assert.deepEqual({...call.outcome.content, head: call.outcome.content.head.length, tail: call.outcome.content.tail.length},
    {head: 2000, omitted_characters: page.length - 4000, tail: 2000})
  assert.ok(last[0].omitted > 0 && typeof last[0].executionId === 'string', 'Older calls become counts beside their execution reference')
})

test('shared task can exceed three stages, returns blockers and never promotes a rejected specialist review', async t => {
  for (const scenario of ['four', 'blocked', 'conflict', 'failure', 'limit'] as const) {
    let stages = 0
    const worker = workerTool(async () => {
      stages++
      return scenario === 'failure' ? {isError: true, content: 'Worker failed'} : {isError: false,
        content: {...progress('stage ' + stages), problems: scenario === 'conflict' ? ['Required test failed'] : []}}
    }, 'task_execute')

    const catalog = taskCatalog(input => ({decision: scenario === 'blocked' ? 'blocked' : scenario === 'limit' || scenario === 'four' && input.rounds < 4 ? 'continue' : 'completed',
      reason: scenario === 'blocked' ? 'missing_input' : scenario === 'limit' || scenario === 'four' && input.rounds < 4 ? 'unmet_requirement' : 'goal_met'}))
    const {routines} = composeRoutines(taskDefinitions(), catalog, [worker],
      ['task_classifier', 'task_execute', ...taskDefinitions().map(item => item.definition.name)], new Map(), false, new Map(), code)
    const {control} = await setup([...catalog.bindings, worker, ...routines.map(item => item.binding)])
    t.after(() => control.close())
    const entry = routines.find(item => item.binding.id === 'task')!
    const id = await control.start('task', {goal: 'Complete the requested work'}, entry.permissions, {...limits, calls: 30, steps: 100})
    const result = await control.run(id)
    if (scenario === 'failure' || scenario === 'limit') {
      assert.notEqual(result.status, 'completed')
      if (scenario === 'failure') {assert.equal(stages, 1); assert.equal(result.content, 'Worker failed')}
    } else {
      assert.equal(result.status, 'completed', JSON.stringify(result))
      assert.equal((result.content as any).status, scenario === 'four' ? 'completed' : 'blocked')
      assert.equal(stages, scenario === 'four' ? 4 : 1)
      if (scenario === 'conflict') assert.deepEqual((result.content as any).problems, ['Required test failed'])
    }
  }
})

test('async caller skips simple input and receives independent task completions out of order while remaining responsive', async t => {
  const releases = new Map<string, () => void>(), seen: GenerationInput[] = []
  const worker = workerTool(async args => {
    const {goal} = args as {goal: string}
    await new Promise<void>(resolve => releases.set(goal, resolve))
    return {isError: false, content: progress(goal)}
  }, 'task_execute')

  const choices = taskCatalog(() => ({decision: 'completed', reason: 'goal_met'}))
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation(input => {
    seen.push(input)
    if (input.messages?.some(item => item.content === 'Two complex goals')) return {...answer('Starting'), status: 'tool_calls', calls: [
      {id: 'one', name: 'task', args: {goal: 'first'}}, {id: 'two', name: 'task', args: {goal: 'second'}},
    ]}
    return answer(input.messages?.length ? 'Direct answer' : input.notifications?.length ? 'Task result received' : 'Tasks accepted')
  }), {identity: 'controlled-model'}), choices.resolve({select: {operation: 'classification'}}, {operation: 'classification'}).resource])
  const main = parseRoutine(`---
name: main
description: Controlled task caller
conversation: true
model:
  select:
    operation: generation
tools:
  - task:
      async: true
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
Handle simple input directly and delegate complex work.`)
  const {routines} = composeRoutines([main, ...taskDefinitions()], catalog, [worker],
    ['model', 'task_classifier', 'task_execute', ...taskDefinitions().map(item => item.definition.name)], new Map(), false, new Map(), code)
  const {control} = await setup([...catalog.bindings, worker, ...routines.map(item => item.binding)])
  t.after(() => control.close())
  const id = await control.start('main', undefined, routines.find(item => item.binding.id === 'main')!.permissions, {...limits, calls: 100, steps: 200})
  const until = async (condition: () => boolean) => {
    for (let n = 0; n < 500; n++) {if (condition()) return; await control.pump(); await flush(); assert.equal(control.view(id).outcome, null)}
    assert.fail('Task conversation did not reach its boundary')
  }
  await control.send(id, {id: 'simple', content: 'Hello'})
  await until(() => seen.length === 1 && control.view(id).waitingInput)
  assert.equal(control.executions.length, 1)
  await control.send(id, {id: 'complex', content: 'Two complex goals'})
  await until(() => releases.size === 2 && control.view(id).waitingInput)
  await control.send(id, {id: 'question', content: 'Are you there?'})
  await until(() => seen.some(input => input.messages?.some(item => item.id === 'question')) && control.view(id).waitingInput)
  releases.get('second')!()
  await until(() => seen.some(input => input.notifications?.length) && control.view(id).waitingInput)
  releases.get('first')!()
  await until(() => seen.flatMap(input => input.notifications ?? []).length === 2 && control.view(id).waitingInput)
  const events = seen.flatMap(input => input.notifications ?? [])
  assert.deepEqual(events.map(item => (item.outcome.content as any).goal), ['second', 'first'])
  const calls = control.view(id).calls.filter(item => item.target?.definition.name === 'task')
  assert.equal(calls.length, 2)
  assert.deepEqual(new Set(events.map(item => item.id)), new Set(calls.map(item => item.id)))
})

test('a failed independent review retains completed work without rerunning the worker or claiming acceptance', async t => {
  for (const phase of ['prepare', 'execute'] as const) {
    let effects = 0, requests = 0
    const prior = taskCatalog(() => ({decision: 'completed', reason: 'goal_met'}))
      .resolve({select: {operation: 'classification'}}, {operation: 'classification'})
    const failure = {error: {type: phase === 'prepare' ? 'context_length_exceeded' : 'api_error'}}
    const catalog = new ModelCatalog([new ControlledClassification(prior.descriptor, {...prior.classification,
      prepare(input, settings) {
        if (phase === 'prepare' && Object.hasOwn(input.state as object, 'input')) throw new ModelConstraintError(failure)
        return prior.classification.prepare(input, settings)
      },
      async execute() {requests++; return {isError: true, content: failure}},
    }, {identity: prior.identity})])
    const report = {summary: 'The authorized effect completed.', deliverable: {receipt: 'exact-effect'}}
    const worker = workerTool(async () => {effects++; return {isError: false, content: {...progress('unchanged'), report}}}, 'task_execute')

    const {routines} = composeRoutines(taskDefinitions(), catalog, [worker],
      ['task_classifier', 'task_execute', ...taskDefinitions().map(item => item.definition.name)], new Map(), false, new Map(), code)
    const {control} = await setup([...catalog.bindings, worker, ...routines.map(item => item.binding)])
    t.after(() => control.close())
    const entry = routines.find(item => item.binding.id === 'task')!
    const id = await control.start('task', {goal: 'Perform the authorized effect once.'}, entry.permissions, limits)
    const outcome = await control.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as any
    assert.equal(result.status, 'blocked')
    assert.deepEqual(result.report, report)
    assert.equal(result.work.length, 1)
    assert.equal(result.rounds, 1)
    assert.match(result.problems[0], new RegExp(failure.error.type))
    assert.equal(effects, 1)
    assert.equal(requests, phase === 'prepare' ? 0 : 1)
    const check = control.view(id).calls.find(call => call.target?.definition.name === 'task_check')!
    assert.equal(check.outcome?.status, 'failed', 'The actual review failure remains recorded')
  }
})
