---
name: task_execute
description: Run one general work stage and attach observations of its actual tool calls for independent review.
language: javascript
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
input:
  type: object
output:
  type: object
tools:
  - task_work:
      output: true
  - machine.execution.observe
---
// The checker and the next stage read an account of the recorded calls whose
// size does not grow with the work: each long value keeps its head and tail,
// and the newest calls fill a fixed allowance while older calls become counts.
// Complete calls remain in History under their execution and call IDs.
const bound = {value: 4000, account: 48000}

function excerpt(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined || text.length <= bound.value) return value
  let head = bound.value / 2, tail = text.length - bound.value / 2
  // Never split a UTF-16 surrogate pair.
  if (text.charCodeAt(head - 1) >= 0xd800 && text.charCodeAt(head - 1) <= 0xdbff) head--
  if (text.charCodeAt(tail) >= 0xdc00 && text.charCodeAt(tail) <= 0xdfff) tail++
  return {head: text.slice(0, head), omitted_characters: tail - head, tail: text.slice(tail)}
}

function record(call) {
  return {id: call.id, name: call.name, status: call.status,
    ...(call.args === undefined ? {} : {args: excerpt(call.args)}),
    ...(call.outcome ? {outcome: {status: call.outcome.status, content: excerpt(call.outcome.content)}} : {})}
}

function account(stages) {
  let room = bound.account
  const fitted = []
  for (let s = stages.length - 1; s >= 0; s--) {
    const stage = stages[s], calls = []
    let omitted = stage.omitted ?? 0
    for (let c = stage.calls.length - 1; c >= 0; c--) {
      const size = JSON.stringify(stage.calls[c]).length
      if (size <= room) {room -= size; calls.unshift(stage.calls[c])}
      else {room = -1; omitted++}
    }
    fitted.unshift({executionId: stage.executionId, calls, ...(omitted ? {omitted} : {})})
  }
  return fitted
}

export default async function(input, tools, context) {
  const work = tools.task_work(input)
  const report = await work
  const {executionId} = await context.receipt(work)
  context.emit({type: 'response.completed', response: {id: 'report:' + executionId, content: report.summary}})
  if (!executionId) throw new Error('Task work requires its recorded child execution.')
  const calls = []
  let after = 0
  while (true) {
    const page = await tools["machine.execution.observe"]({execution: executionId, after, evidence: true})
    if (page.executionId !== executionId) throw new Error(`Task observation changed execution identity. Expected=${executionId}; received=${page.executionId}. Do not merge records from different workers or repeat completed work to obtain another receipt.`)
    calls.push(...page.calls.map(record))
    if (!page.more) break
    if (!Number.isInteger(page.cursor) || page.cursor <= after) throw new Error(`Task observation did not advance its cursor. Execution=${executionId}; requested after=${after}; returned cursor=${page.cursor}; more=${page.more}. Evidence is incomplete. Preserve the worker report and repair inspection instead of repeating its effects.`)
    after = page.cursor
  }
  const evidence = account([...input.evidence, {executionId, calls}])
  return {report, problems: [], evidence, carry: {}, blocked: false}
}
