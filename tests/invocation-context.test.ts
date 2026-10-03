import {test} from 'node:test'
import assert from 'node:assert/strict'
import {builderMachine, candidate, observation} from './fixtures/agent-builder.ts'
import {contextTool} from '../composition/context.ts'

const goal = 'Check delivered_sample. Preserve this exact request.'

test('a builder position reads the exact original conversation through the ordinary retained reader', async t => {
  const run = await builderMachine(t, {
    develop: (_round, text) => text.includes('"tool_calls"') ? {answer: candidate(null)} : {call: 'get_context'},
    verify: () => ({answer: observation('passed', 'Observed.')}),
    conclude: () => ({answer: {done: true, summary: 'Checked.', problems: []}}),
    evaluate: ['complete'],
  })
  await run.ask(goal)
  const work = run.machine.executions.find(item => item.target.definition.name === 'develop')!
  const read = run.machine.inspect(work.id).calls.find(call => call.target?.definition.name === 'get_context')!
  const context = read.outcome!.content as any
  assert.deepEqual(context.messages.map((message: any) => message.content), [goal])
  assert.deepEqual(context.calls.find((call: any) => call.childId === work.id).target, {id: work.target.id, name: 'develop'},
    'Admitted calls are identified without repeating complete Tool definitions')
  assert.deepEqual(await run.machine.value(work.input!), {goal}, 'The conversation passes the request itself as the development input')
  // The same receipt reads the same frozen caller facts after later work, and selects no other execution.
  const reader = contextTool({atCall: id => run.machine.queries.atCall(id), value: ref => run.machine.value(ref), describeState: view => run.machine.describeState(view)})
  assert.ok('tool' in reader)
  const reread = await reader.tool.execute({}, {id: read.id, signal: new AbortController().signal})
  assert.deepEqual(reread.content, context, 'Later work does not rewrite the frozen caller read')
  await assert.rejects(reader.tool.execute({target: 'another-execution'}, {id: read.id, signal: new AbortController().signal}), /unexpected target/)
})

test('every position of the development loop belongs to the one invocation the conversation started', async t => {
  const run = await builderMachine(t, {
    develop: () => ({answer: candidate(null)}),
    verify: () => ({answer: observation('passed', 'Observed.')}),
    conclude: () => ({answer: {done: true, summary: 'Checked.', problems: []}}),
    evaluate: ['complete'],
  })
  await run.ask(goal)
  const work = run.machine.executions.filter(item => item.target.definition.name === 'develop')
  assert.equal(work.length, 1, 'Transfers move one execution through its positions; they start no sibling work')
  assert.equal(run.machine.inspect(work[0]!.id).position?.target.definition.name, 'conclude')
  const caller = await run.machine.queries.atCall(work[0]!.parentCallId!)
  assert.equal(caller.id, run.conversation)
  assert.throws(() => run.machine.queries.atCall('unrelated-call'), /Unknown call/)
})
