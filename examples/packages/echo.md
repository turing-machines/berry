---
name: echo
description: Return a named message without model inference.
language: javascript
input:
  type: object
  properties:
    name:
      type: string
      description: Name to greet.
  required:
    - name
  additionalProperties: false
output:
  type: object
  properties:
    message:
      type: string
  required:
    - message
  additionalProperties: false
---
export default function (input) {
  return {message: `Hello, ${input.name}!`}
}
