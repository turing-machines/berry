---
name: remind
description: Publish a literal reminder through the shared reminder library.
language: javascript
tools: [publish_reminder]
---
export default function (input, tools) { return tools.publish_reminder(input) }
