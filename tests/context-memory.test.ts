import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Context, type ContextTurn} from '../machine/context/context.ts'
import {boundedProjection, contextPage, jsonBytes} from '../machine/context/projection.ts'

test('context pages preserve a text BOM at a page boundary', () => {
  const source = 'abc\uFEFFretained', pages: string[] = []
  let offset = 0
  for (;;) {
    const page = contextPage(source, offset, 4)
    pages.push(page.text)
    if (page.next === null) break
    offset = page.next
  }
  assert.equal(JSON.parse(pages.join('')), source)
  assert.equal(Buffer.byteLength(pages.join('')), jsonBytes(source))
})
import {configurationInput} from '../machine/context/configuration.ts'
import {prepareFragment} from '../machine/context/compaction.ts'
import {contextManagement} from '../machine/context/policy.ts'
import {contextPolicy} from '../composition/context-policy.ts'
import {inputLimit} from '../machine/models/input.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {address, encode, type Json} from '../machine/memory/value.ts'

const result = {secret: 'Original observation 💚 '.repeat(2000)}
const turn: ContextTurn = {id: 'generation-call', messages: [{id: 'user', content: 'Keep the exact request.'}],
  response: {status: 'tool_calls', text: 'Read the result.', calls: [{id: 'tool-call', name: 'read', args: {path: 'exact'}}],
    continuation: {opaque: 'original provider value'}, usage: null, metadata: null},
  results: [{id: 'tool-call', outcome: {status: 'completed', content: result}}]}

test('prepared input diagnostics attribute large fields without copying their content', () => {
  const input = {'a/b': {'~result': 'private-evidence'.repeat(1000)}, small: 'keep'}
  const error = inputLimit(input, 1000)!.error
  assert.equal(error.estimated, true)
  assert.equal(error.attribution.representation, 'prepared_json')
  assert.ok(error.attribution.paths.some(item => item.path === '/a~1b/~0result' && item.bytes === jsonBytes(input['a/b']['~result'])))
  assert.ok(error.attribution.paths.length <= 16)
  assert.equal(encode(error).includes('private-evidence'), false)
  const largeName = 'k'.repeat(10000)
  const named = inputLimit({[largeName]: input}, 1000)!.error.attribution.paths
  assert.ok(jsonBytes(named) < 4096)
  assert.ok(named.every(field => 'path_digest' in field))
})

test('configuration projection bounds the entire encoded view and labels incomplete evidence', () => {
  const input = {input: {goal: 'Original goal', evidence: '\u0000💚\\"'.repeat(20000)}, instructions: 'Choose settings.',
    tools: [{name: 'read', description: 'd'.repeat(30000)}], turns: [turn]}
  const value = configurationInput(input, {fields: ['effort'], defaults: {effort: 'low'}}, 4096) as any
  assert.ok(jsonBytes(value) <= 4096)
  assert.equal(value.evidence.input.complete, false)
  assert.equal(value.evidence.input.digest, address(input.input))
  assert.equal(value.evidence.input.text.isWellFormed(), true)
  assert.equal(value.request.context.completed_turns, 1)
  assert.deepEqual(value.request.tools, ['read'])
  assert.equal(input.tools[0]!.description.length, 30000)
  assert.equal(encode(value).includes('original provider value'), false)
  assert.equal(value.request.turns, undefined)
  const small = boundedProjection({}, {input: {value: 'exact'}}, 512) as any
  assert.equal(small.evidence.input.complete, true)
  assert.deepEqual(JSON.parse(small.evidence.input.text), {value: 'exact'})
  assert.throws(() => boundedProjection({catalog: 'x'.repeat(5000)}, {}, 512), ModelConstraintError)
})

test('a derived observation preserves protected messages, actions, statuses, full tools and original history', () => {
  const original = new Context().append(turn).append({id: 'later-generation',
    response: {status: 'completed', text: 'Observed.', calls: [], continuation: {opaque: 'later signed value'}, usage: null, metadata: null}, results: []})
  const context = original.select({start: 0, observations: [{turn: turn.id, call: 'tool-call', description: 'A large observation was read.'}]})
  const tools = [{name: 'read', description: 'Read exact evidence.'}]
  const prepared = context.compile({instructions: 'Keep instructions.', input: {goal: 'Exact goal'}, tools})
  assert.deepEqual(context.turns, original.turns)
  assert.deepEqual(prepared.tools, tools)
  assert.deepEqual(prepared.input, {goal: 'Exact goal'})
  assert.deepEqual(prepared.turns[0]!.messages, turn.messages)
  assert.deepEqual(prepared.turns[0]!.response, turn.response)
  assert.equal(prepared.turns[0]!.replay, 'portable')
  assert.equal(prepared.turns[1]!.replay, 'portable', 'Later opaque continuation cannot be reused under an edited prefix')
  assert.equal(prepared.turns[0]!.results[0]!.outcome.status, 'completed')
  const projected = prepared.turns[0]!.results[0]!.outcome.content as any
  assert.equal(projected.context_observation.source.digest, address(result))
  assert.ok(jsonBytes(projected) < jsonBytes(result))
  assert.deepEqual(new Context(JSON.parse(encode(context.state))).compile({instructions: 'Keep instructions.', input: {goal: 'Exact goal'}, tools}), prepared)
  assert.throws(() => original.select({start: 0, observations: [{turn: 'unrelated', call: 'tool-call', description: 'Invented'}]}), /terminal tool result/)
  assert.throws(() => original.select({start: 1, observations: [{turn: turn.id, call: 'tool-call', description: 'Hidden'}]}), /terminal tool result/)
  const pending = new Context().append({...turn, results: [{id: 'tool-call', outcome: {status: 'accepted', content: {callId: 'child', executionId: 'execution'}}}]})
  assert.throws(() => pending.select({start: 0, observations: [{turn: turn.id, call: 'tool-call', description: 'Done'}]}), /terminal tool result/)
})

test('exact original evidence can be reconstructed from bounded UTF-8 pages after restoring a derived view', () => {
  const context = new Context(JSON.parse(encode(new Context().append(turn).state)))
  const content = context.turns[0]!.results[0]!.outcome.content
  const chunks: string[] = []
  let offset = 0
  for (;;) {
    const page = contextPage(content, offset, 257)
    assert.equal(page.digest, address(result))
    assert.ok(new TextEncoder().encode(page.text).length <= 257)
    assert.equal(page.text.isWellFormed(), true)
    chunks.push(page.text)
    if (page.next === null) break
    assert.ok(page.next > offset)
    offset = page.next
  }
  assert.deepEqual(JSON.parse(chunks.join('')), result)
  assert.throws(() => contextPage('💚', 2, 4), /bounds/)
  assert.throws(() => contextPage(result, offset, 4097), /bounds/)
})

test('summary planning accounts for rolling state and framing and never partitions accepted requests or media', () => {
  const source = 'a💚日本語'.repeat(2000)
  const parts: string[] = []
  const prepare = (input: Json) => {
    const request = {instructions: 'Summarize.', previous_summary: 'x'.repeat(1800), input}
    ModelConstraintError.check(inputLimit(request, 1500, 100))
    return request
  }
  let offset = 0
  while (offset < source.length) {
    const fragment = prepareFragment(source, offset, source.length - offset, prepare)
    assert.ok(fragment.length > 0)
    const text = (fragment.args as {input: string}).input
    assert.equal(text.isWellFormed(), true)
    parts.push(text)
    offset += fragment.length
  }
  assert.equal(parts.join(''), source)
  assert.throws(() => prepareFragment(source, 0, source.length, prepare, true), ModelConstraintError)
  assert.throws(() => prepareFragment({parts: [{raw: 'x'.repeat(5000), mediaType: 'image/png'}]}, 0, 1, prepare), ModelConstraintError)
  let attempts = 0
  assert.throws(() => prepareFragment(source, 0, source.length, () => {attempts++; throw new ModelConstraintError({error: {type: 'unsupported_modality'}})}), ModelConstraintError)
  assert.equal(attempts, 1)
})

test('host context policy is immutable, replaceable and rejects unbounded or malformed management', () => {
  const alternative = contextManagement({...contextPolicy, compaction: {...contextPolicy.compaction, instructions: 'Preserve exact task identifiers.', max_attempts: 2}})
  assert.notEqual(address(alternative), address(contextPolicy))
  assert.throws(() => { (alternative.compaction as {max_attempts: number}).max_attempts = 8 }, TypeError)
  for (const invalid of [null, {}, {...contextPolicy, configuration: {max_bytes: 0}},
    {...contextPolicy, compaction: {...contextPolicy.compaction, input_fraction: '0.6'}},
    {...contextPolicy, compaction: {...contextPolicy.compaction, max_attempts: 0}},
    {...contextPolicy, compaction: {...contextPolicy.compaction, max_input_tokens: 512}},
    {...contextPolicy, compaction: {...contextPolicy.compaction, instructions: null}}])
    assert.throws(() => contextManagement(invalid as any), /Invalid context management policy/)
})
