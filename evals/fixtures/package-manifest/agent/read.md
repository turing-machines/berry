---
name: read
description: Read a transferred component without external requests.
language: javascript
tools: [portable.read]
---
export default (input, tools) => tools['portable.read'](input)
