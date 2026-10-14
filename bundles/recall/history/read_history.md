---
name: read_history
description: Read up to eight exact text spans from one permitted Berry conversation or native ACP session. Use execution with the original Berry instance, or source/agent/session from native discovery. Returned locators identify original values and UTF-8 spans; cursor continues the same observed prefix. Native replay is read once per traversal. Projection includes original text messages and completed responses, expands imported transcripts, and reports skipped non-text/control records. No prompt, navigation, publication or inference. Use the final checkpoint to read newly appended Berry messages later; refresh a native source without a cursor to observe a new replay.
language: javascript
catalog: true
input:
  type: object
  properties:
    history:
      oneOf:
        - type: object
          properties: {execution: {type: string}}
          required: [execution]
          additionalProperties: false
        - type: object
          properties:
            source: {type: string}
            agent: {type: string}
            session: {type: object, properties: {$ref: {type: string}}, required: [$ref], additionalProperties: false}
          required: [source, agent, session]
          additionalProperties: false
    cursor: {type: object, additionalProperties: true, description: Exact cursor returned for this history. It never grants access to another source.}
    original: {type: object, additionalProperties: true, description: "Exact metadata.source from a search hit. Verifies and rereads that original text span directly, without another native replay. Omit cursor and after."}
    after: {type: integer, minimum: 0, description: Berry message position from a completed checkpoint. Omit cursor when refreshing.}
    limit: {type: integer, minimum: 1, maximum: 8}
  required: [history]
  additionalProperties: false
tools: [machine.execution.read, machine.catalog.read, read_session]
---
import {readHistory} from './history.js';
export default async function(input, tools, invocation) {
  return readHistory(input, tools, invocation);
}
