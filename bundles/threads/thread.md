---
name: thread
description: Deliver the person's message to a thread and return the thread's answer once its turn ends. Work started with the message as its input is only awaited.
language: javascript
input:
  type: object
  properties:
    thread:
      type: string
      description: The thread's instance.
    title:
      type: string
      description: The name of the thread's agent.
    request:
      type: string
      description: A short preview of the request.
    message:
      description: The content delivered to the thread; absent when the thread was started with it as input.
  required:
    - thread
    - title
    - request
  additionalProperties: false
output:
  type: object
tools:
  - machine.execution.send
  - machine.execution.subscribe
  - machine.execution.inspect
port:
  input: true
  output: false
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
export default async function (input, tools, port) {
  const receipt = input.message === undefined ? {executionId: input.thread, sequence: 0}
    : await tools['machine.execution.send']({execution: input.thread, instance: true, content: input.message})
  // The delivery stays open until the thread's turn ends, and returns what it
  // answered then: its result, a question for the person, or its outcome. A
  // conversation answers in a completed response; other work in its output.
  const filter = {type: 'object', properties: {type: {const: 'response.completed'}}, required: ['type']}
  const {subscriptionId} = await tools['machine.execution.subscribe']({execution: receipt.executionId, after: receipt.sequence,
    output: true, settled: true, ...(input.message === undefined ? {} : {filter}), messages: 1})
  let notice
  do notice = await port.receive(); while (notice.correlation !== subscriptionId)
  const observed = await tools['machine.execution.inspect']({execution: notice.content.execution,
    ...(notice.content.type === 'execution.output' ? {sequence: notice.content.sequence} : {})})
  return {thread: input.thread, title: input.title, request: input.request, status: observed.status,
    answer: observed.output ?? null, ...(observed.outcome ? {outcome: observed.outcome} : {})}
}
