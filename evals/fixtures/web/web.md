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
        - web_search
        - web_fetch
        - web_preview
    args:
      type: object
  required:
    - operation
    - args
  additionalProperties: false
tools:
  - web_search
  - web_fetch
  - web_preview
---
export default async function(input, tools) {
  return tools[input.operation](input.args)
}
