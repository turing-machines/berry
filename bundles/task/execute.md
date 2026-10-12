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
    calls.push(...page.calls)
    if (!page.more) break
    if (!Number.isInteger(page.cursor) || page.cursor <= after) throw new Error(`Task observation did not advance its cursor. Execution=${executionId}; requested after=${after}; returned cursor=${page.cursor}; more=${page.more}. Evidence is incomplete. Preserve the worker report and repair inspection instead of repeating its effects.`)
    after = page.cursor
  }
  const evidence = [...input.evidence, {executionId, calls}]
  return {report, problems: [], evidence, carry: {}, blocked: false}
}
