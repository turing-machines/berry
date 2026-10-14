---
name: continue_session
description: Open the exact selected native conversation and deliver the user's requested work to its existing Berry instance. The conversation owns native continuity, settings and Tools; this routine never calls the native prompt Tool. Returns the original input receipt, not a completed task.
language: javascript
input:
  type: object
  properties:
    source: {type: string}
    agent: {type: string}
    session: {type: object, properties: {$ref: {type: string}}, required: [$ref], additionalProperties: false}
    content: {}
  required: [source, agent, session, content]
  additionalProperties: false
tools:
  - open_session: {output: true}
  - machine.execution.send
port:
  input: false
  output: true
  limits: {messages: 4, bytes: 16384, pending: 4}
---
export default async function(input, tools) {
  const opened = await tools.open_session({source: input.source, agent: input.agent, session: input.session});
  const delivery = await tools['machine.execution.send']({execution: opened.instance, instance: true, content: input.content});
  return {...opened, delivery};
}
