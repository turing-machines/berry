import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context, type ContextTurn } from './context.ts'

const turn = (id: string): ContextTurn => ({ id, response: {
  status: 'tool_calls', text: '', calls: [{ id: 'provider-id', name: 'lookup' }],
  continuation: { opaque: id }, usage: null, metadata: null,
}, results: [{ id: 'provider-id', outcome: { status: 'completed', content: `Evidence ${id}` } }] })
const input = { instructions: 'Do the task.', input: 'original input', tools: [] }

test('public replay survives restoration while new turns preserve their native continuation', () => {
  const original = new Context().append(turn('old'))
  const edited = new Context(original.portable().state).append(turn('new'))
  assert.deepEqual(edited.compile(input).turns.map(item => item.replay), ['portable', undefined])
  assert.deepEqual(edited.turns[0]!.response, original.turns[0]!.response)
  assert.equal(original.turns[0]!.replay, undefined)
})

test('context selects complete exchanges, preserves provenance, and restores omitted evidence', () => {
  const context = new Context().append(turn('a')).append(turn('b'))
  const selected = context.select({ start: 1, summary: 'Evidence a was processed.' })
  const compiled = selected.compile(input)
  assert.equal(compiled.summary, 'Evidence a was processed.')
  assert.equal(compiled.input, input.input)
  assert.equal(compiled.instructions, input.instructions)
  assert.deepEqual(compiled.turns.map(t => t.response.continuation), [{ opaque: 'b' }])
  assert.deepEqual(selected.turns.map(t => t.id), ['a', 'b'])
  assert.deepEqual(selected.select({ start: 0 }).compile(input), context.compile(input))
  assert.equal(context.selection.start, 0)
  assert.ok(Object.isFrozen(selected.selection) && Object.isFrozen(selected.turns[0]!.results))
  assert.throws(() => { (selected.selection as { start: number }).start = 0 })
})

test('omission without summary is explicit and a later append preserves the selected prefix', () => {
  const context = new Context().append(turn('a')).select({ start: 1 }).append(turn('b'))
  const compiled = context.compile(input)
  assert.match(compiled.summary!, /omitted without a summary/)
  assert.equal(compiled.turns.length, 1)
  assert.equal(context.turns.length, 2)
})

test('context rejects invalid selection, partial exchanges, reordered results and duplicate machine identities', () => {
  const context = new Context().append(turn('a'))
  for (const selection of [{ start: -1 }, { start: 2 }, { start: 0.5 }, { start: 0, summary: 'invented' },
    { start: 1, summary: '' }, { start: 1, summary: '  ' }, { start: 0, extra: true }]) {
    assert.throws(() => context.select(selection), /Invalid context selection/)
  }
  assert.throws(() => new Context().append({ ...turn('a'), results: [] }), /complete, ordered/)
  assert.throws(() => new Context().append({ ...turn('a'), results: [{ id: 'wrong', outcome: { status: 'completed', content: 'x' } }] }), /complete, ordered/)
  assert.throws(() => context.append(turn('a')), /identity/)
})

test('context keeps message provenance through selection and accepts completed answers only with no pending tools', () => {
  const messages = [{ id: 'correction', content: { task: 'Revised task' } }]
  const earlier = { ...turn('a'), messages }
  const context = new Context().append(earlier).append({ ...turn('b'),
    response: { ...turn('b').response, status: 'completed' as const, text: 'prior answer', calls: [] }, results: [] })
  assert.deepEqual(context.compile(input).turns[0]!.messages, messages)
  assert.equal(context.select({ start: 1 }).compile(input).turns[0]!.messages, undefined)
  assert.deepEqual(context.select({ start: 0 }).compile(input).turns[0]!.messages, messages)
  assert.throws(() => context.append({ ...turn('c'), messages }), /message identity/)
  assert.throws(() => new Context().append({ ...earlier, messages: [{ id: '', content: 'bad' }] }), /port message/)
  assert.throws(() => new Context().append({ ...turn('a'), response: { ...turn('a').response, status: 'incomplete', calls: [] }, results: [] }), /complete, ordered/)
})
