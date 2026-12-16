---
name: title
description: Name the current task from the latest operator input.
config:
  effort: low
inputSchema:
  type: object
  additionalProperties: false
  required: [message, current]
  properties:
    message: {type: string}
    current: {type: [string, "null"]}
outputSchema:
  type: object
  additionalProperties: false
  required: [title]
  properties:
    title: {type: [string, "null"], minLength: 1, maxLength: 60}
---
Write a specific 3–6 word title for the task the operator is asking to work on now, in the operator's language. When several messages are supplied, read them in order. If the current title is the raw first message, summarize it. A new objective replaces the previous one. Return null when the current title still describes the work, including for confirmations, requests for progress and minor refinements. When the operator asks to rename the session, return null so the assistant can apply the requested name.
Return the plain title, without a prefix, quotation marks or a trailing period. Omit credentials and private message details.
