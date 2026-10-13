import {test} from 'node:test'
import assert from 'node:assert/strict'
import {builderMachine, candidate, observation} from './fixtures/agent-builder.ts'
import {contextTool} from '../composition/context.ts'

const goal = 'Check delivered_sample. Preserve this exact request.'

test('a builder position reads the exact original conversation through the ordinary retained reader', async t => {
  const run = await builderMachine(t, {
    develop: (_round, text) => text.includes('"tool_calls"') ? {answer: candidate(null)} : {call: "machine.context.read"},
    verify: () => ({answer: observation('passed', 'Observed.')}),
    conclude: () => ({answer: {done: true, summary: 'Checked.', problems: []}}),
    evaluate: ['complete'],
  })
  await run.ask(goal)
  const work = run.machine.executions.find(item => item.target.definition.name === 'develop')!
  const read = (await run.machine.details(work.id)).calls.find(call => call.target?.definition.name === "machine.context.read")!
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

// A continuation is code between the conversation and the position it re-invokes.
// The position still reads the conversation that started the work: the reader
// walks through code callers to the nearest public model context.
test('a position continued through resume reads the original conversation through the code caller', async t => {
  let root = ''
  const run = await builderMachine(t, {
    // Round one spends its allowance listing; its final, tool-free call answers with no report, and
    // the correction that would follow has no call left: the checkpoint is the builder's own input.
    develop: (round, text, request) => {
      if (round === 1) return request.tool_choice === 'none' ? {answer: 'The report is not ready.'} : {call: "computer.list_directory", args: {path: '.'}}
      return text.includes('"role":"tool"') ? {answer: candidate({id: 'sample', version: 0, root})} : {call: "machine.context.read"}
    },
    verify: () => ({answer: observation('passed', 'Observed.')}),
    evaluate: ['accepted'],
  }, {calls: 12})
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const conversation = (await run.machine.details(run.conversation))
  const develop = conversation.calls.find(call => call.target?.definition.name === 'develop')!
  assert.deepEqual((develop.outcome!.content as {position: string; input: unknown}).position, 'develop', 'The builder ran out before a valid report')
  const resume = conversation.calls.find(call => call.target?.definition.name === 'resume')!
  const continued = run.machine.inspect(resume.childId!).calls.find(call => call.target?.definition.name === 'develop')!
  const read = (await run.machine.details(continued.childId!)).calls.find(call => call.target?.definition.name === "machine.context.read")!
  const context = read.outcome!.content as {messages: {content: unknown}[]; callId: string; calls: {id: string}[]}
  assert.equal(read.outcome!.status, 'completed', JSON.stringify(read.outcome))
  assert.deepEqual(context.messages.map(message => message.content), [goal], 'The continued position reads the conversation, not the code that re-invoked it')
  assert.equal(context.callId, resume.id, 'The read names the conversation call that led here')
  assert.ok(context.calls.some(call => call.id === develop.id) && context.calls.some(call => call.id === resume.id))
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
