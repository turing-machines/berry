import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {trajectory} from '../graders/trajectory.ts'
import {contextPolicy} from '../../composition/context-policy.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {ControlledGeneration} from '../../tests/fixtures/model-resource.ts'
import type {Generation, GenerationInput, GenerationResult} from '../../machine/models/generation.ts'
import {composeRoutines} from '../../composition/native.ts'
import {parseRoutine} from '../../native/parse.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {setup, tool, limits, flush} from '../../tests/helpers.ts'
import {readTrajectory} from '../../machine/context/trajectory.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import type {Reference} from '../../machine/memory/memory.ts'

const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'fixture', id: 'fixture',
  operation: 'generation', input_modalities: ['text', 'image'], output_modalities: ['text'], interaction: 'request',
  context_length: 8192, max_output_tokens: 512, tools: true, structured_output: true,
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 512}, pricing: null, source: 'fixture', observed_at: '2026-09-28'}
const response = (text: string, calls: GenerationResult['calls'] = [], usage: Json = null): GenerationResult => ({
  status: calls.length ? 'tool_calls' : 'completed', text, calls, usage, continuation: null, metadata: null})

export default scenario({id: 'context-retention', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 67108864,
  description: 'Default automatic compaction across 64 original effects and a real SQLite close/reopen preserves complete History, exact input and the selected context interval. Controlled generation makes every boundary deterministic.',
  async run(context) {
    let effects = 0, summaries = 0
    const requests: GenerationInput[] = []
    const generation: Generation = {
      definition: {name: 'generate', description: 'Repeated compaction witness', input: {type: 'object'}, output: {type: 'object'}},
      prepare: input => ({input}),
      async execute(args) {
        const input = (args as {input: GenerationInput}).input
        if (input.instructions === contextPolicy.compaction.instructions) {
          summaries++
          return {isError: false, content: response('Completed effects remain in the retained trajectory. '.repeat(12))}
        }
        requests.push(input)
        assert.ok(input.turns.length <= 3)
        return {isError: false, content: effects === 64 ? response('done')
          : response('', [{id: `effect-${effects}`, name: 'effect'}], {total_tokens: 5000})}
      },
    }
    const effect = tool(async () => ({isError: false, content: `original-effect-${++effects}`}), 'effect')
    const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation)])
    const source = parseRoutine('---\nname: main\ndescription: Repeated default compaction\nmodel: {provider: fixture, id: fixture}\ntools: [effect]\n---\nComplete the original task.')
    const routine = composeRoutines([source], catalog, [effect], ['model', 'effect']).routines[0]!
    const bindings = [...catalog.bindings, effect, routine.binding]
    const path = join(context.directory, 'history.sqlite')
    let subject = await setup(bindings, new FileStore(path), undefined, undefined, context.log)
    context.defer('control', () => subject.control.close())
    context.collect('history', async () => context.evidence.save('history.bundle', await subject.control.export(), 'application/json'))
    const id = await subject.control.start('main', 'Exact original input', routine.permissions, {...limits, calls: 1000, steps: 2000})
    let restarted = false
    for (let pass = 0; pass < 3000 && !subject.control.view(id).outcome; pass++) {
      context.signal.throwIfAborted()
      await subject.control.pump(); await flush()
      if (!restarted && effects >= 32 && subject.control.view(id).calls.every(call => call.outcome)) {
        await subject.control.close()
        subject = await setup(bindings, new FileStore(path), undefined, undefined, context.log)
        restarted = true
      }
    }
    assert.equal(restarted, true)
    assert.deepEqual(subject.control.view(id).outcome, {status: 'completed', content: 'done'})
    assert.equal(effects, 64)
    assert.ok(summaries >= 40)
    assert.ok(requests.every(input => input.input === 'Exact original input'))
    const state = await subject.control.value(subject.control.view(id).state!) as {context: Reference}
    const reader = {get: (ref: string) => subject.control.value(ref)}
    const selected = await readTrajectory(state.context, reader)
    const full = await readTrajectory(state.context, reader, true)
    assert.ok(selected.context.turns.length <= 2)
    assert.equal(full.context.turns.filter(turn => turn.response.calls.length).length, 64)
    assert.ok(encode(selected.trajectory).length < 1400, 'Summary and retained memberships must be shared content')
    assert.equal(new Set(subject.control.view(id).calls.filter(call => call.target?.id === 'effect').map(call => call.id)).size, 64)

    await context.evidence.json('acceptance', {passed: true, effects, summaries, restarted, selectedTurns: selected.context.turns.length, fullTurns: full.context.turns.length})
  },
  graders: [trajectory, {id: 'compaction-retention', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; effects: number; summaries: number; restarted: boolean; selectedTurns: number}>('acceptance')
    return {status: result.passed && result.effects === 64 && result.summaries >= 40 && result.restarted && result.selectedTurns <= 2 ? 'pass' : 'fail',
      explanation: 'Durable automatic compaction retained all 64 original effects without replay across reopening. This controlled contract does not establish semantic summary quality with arbitrary live models.', evidence: ['acceptance', 'history.bundle']}
  }}],
})
