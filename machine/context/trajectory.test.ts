import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Memory} from '../memory/memory.ts'
import {Retained} from '../memory/retained.ts'
import {Context, type ContextTurn} from './context.ts'
import {readTrajectory, retainTrajectory, type TrajectoryView} from './trajectory.ts'

const turn = (id: number): ContextTurn => ({id: `generation-${id}`, response: {status: 'completed', text: `answer-${id}`,
  calls: [], continuation: {opaque: `original-${id}`}, usage: {total_tokens: 100}, metadata: null}, results: []})

test('head and base retain original exchanges while compaction restores only its selected window', async () => {
  const memory = new Memory(), reader = {get: async (ref: string) => memory.get(ref)}
  let previous: TrajectoryView | undefined
  let context = new Context()
  for (let i = 0; i < 128; i++) {
    context = context.append(turn(i))
    if (i > 2) context = context.select({start: i - 1, summary: `summary-${i}`,
      derivation: {source: previous!.root.$ref, calls: [`summary-call-${i}`]}}).portable()
    const scope = new Retained(reader.get, ref => memory.has(ref), previous ? [previous.root.$ref] : [])
    const root = retainTrajectory(context.state, previous, scope.memory)
    memory.prepare(scope.values).publish()
    previous = await readTrajectory(root, reader)
    context = new Context(previous.context)
  }
  assert.equal(previous!.trajectory.length, 128)
  assert.equal(context.turns.length, 2)
  assert.equal(context.offset, 126)
  assert.equal(context.observation.completed_turns, 128)
  assert.equal(context.compile({instructions: 'Continue', tools: []}).turns.length, 2)
  const full = await readTrajectory(previous!.root, reader, true)
  assert.equal(full.context.turns.length, 128)
  assert.deepEqual(full.context.turns[0]!.response.continuation, {opaque: 'original-0'})
  assert.equal(full.context.turns[0]!.replay, 'portable')
  const scope = new Retained(reader.get, ref => memory.has(ref), [previous!.root.$ref])
  const restored = retainTrajectory(new Context(full.context).select({start: 0}).state, full, scope.memory)
  memory.prepare(scope.values).publish()
  assert.equal((await readTrajectory(restored, reader)).context.turns.length, 128)
  const emptyScope = new Retained(reader.get, ref => memory.has(ref), [previous!.root.$ref])
  const empty = retainTrajectory(context.select({start: context.length, summary: 'All prior work'}).state, previous, emptyScope.memory)
  memory.prepare(emptyScope.values).publish()
  const view = await readTrajectory(empty, reader)
  assert.deepEqual(view.trajectory.base, view.trajectory.head)
  assert.equal(view.context.turns.length, 0)
})

test('compaction carries an outstanding receipt across base without rewriting the accepted exchange', async () => {
  const memory = new Memory(), reader = {get: async (ref: string) => memory.get(ref)}
  const accepted: ContextTurn = {...turn(0), response: {...turn(0).response, status: 'tool_calls', calls: [{id: 'provider', name: 'work'}]},
    results: [{id: 'provider', outcome: {status: 'accepted', content: {callId: 'child-call', executionId: 'child'}}}]}
  const scope = new Retained(reader.get, ref => memory.has(ref), [])
  const root = retainTrajectory(new Context().append(accepted).select({start: 1, summary: 'Work is pending'}).state, undefined, scope.memory)
  memory.prepare(scope.values).publish()
  const prior = await readTrajectory(root, reader)
  assert.deepEqual(prior.context.inheritedCalls, ['child-call'])
  const next = new Context(prior.context).append({...turn(1), notifications: [{id: 'child-call', outcome: {status: 'completed', content: 'done'}}]})
  const writing = new Retained(reader.get, ref => memory.has(ref), [root.$ref])
  const completed = retainTrajectory(next.state, prior, writing.memory)
  memory.prepare(writing.values).publish()
  const full = await readTrajectory(completed, reader, true)
  assert.deepEqual(full.context.turns[0], accepted)
  assert.equal(full.context.turns[1]!.notifications![0]!.outcome.content, 'done')
  assert.throws(() => retainTrajectory({...full.context, turns: [{...accepted, response: {...accepted.response, text: 'rewritten'}}, full.context.turns[1]!]}, full, writing.memory), /immutable/)
})
