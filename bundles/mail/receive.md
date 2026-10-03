---
name: mail.receive
description: Check a configured mailbox and admit new correspondence to a granted recipient without inference. Export this routine from an application to schedule it with create_schedule. The host must be running; sender text remains external evidence.
language: javascript
input:
  type: object
  properties:
    mailbox:
      type: string
    recipient:
      type: object
    after:
      type: string
  required: [mailbox, recipient]
  additionalProperties: false
output:
  type: object
tools: [mail]
---
export default async function (input, tools) {
  return tools.mail({action: 'receive', ...input})
}
