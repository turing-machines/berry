---
name: open_review
description: Read the current project for this session's graphical review, including an empty new project. Never generates media.
language: javascript
input: {type: object, properties: {}, additionalProperties: false}
tools:
  - machine.session.state.read
---
export default async function (_input, tools) {
  return tools["machine.session.state.read"]({key: 'project'})
}
