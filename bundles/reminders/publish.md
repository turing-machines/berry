---
name: reminders.publish
description: Publish the exact reminder title and text without inference. Export this routine from an application and schedule that exact prepared export; notification publication is independent of any conversation.
language: javascript
input:
  type: object
  properties:
    title: {type: string}
    text: {type: string}
  required: [title, text]
  additionalProperties: false
output: {type: object}
tools: [machine.notification.publish]
---
export default function (input, tools) { return tools["machine.notification.publish"](input) }
