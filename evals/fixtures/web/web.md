---
name: web
description: Exercise a granted web operation through ordinary native execution.
language: javascript
input:
  type: object
  properties:
    operation:
      type: string
      enum:
        - serper.search
        - web.fetch
        - web.preview
    args:
      type: object
  required:
    - operation
    - args
  additionalProperties: false
tools:
  - serper.search
  - web.fetch
  - web.preview
---
export default async function(input, tools) {
  return tools[input.operation](input.args)
}
