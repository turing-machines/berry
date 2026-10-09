---
name: open_review
description: Read the current project for this instance's graphical review, including an empty new project. Never generates media.
language: javascript
input: {type: object, properties: {}, additionalProperties: false}
tools:
  - get_instance_state
---
export default async function (_input, tools) {
  return tools.get_instance_state({key: 'project'})
}
