---
name: parse
description: Parse prose configuration patches into atomic typed state operations.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - patches
  properties:
    patches:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - patchId
          - content
        properties:
          patchId:
            type: string
          content:
            type: string
outputSchema:
  type: object
  additionalProperties: false
  required:
    - patches
  properties:
    patches:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - patchId
          - ops
        properties:
          patchId:
            type: string
          ops:
            type: array
            items:
              type: object
              additionalProperties: false
              required:
                - kind
                - key
                - value
                - from
                - to
                - delta
                - factor
                - target
              properties:
                kind:
                  type: string
                  enum:
                    - set
                    - rename
                    - add
                    - mul
                    - revert
                key:
                  type:
                    - string
                    - 'null'
                value:
                  type:
                    - string
                    - 'null'
                from:
                  type:
                    - string
                    - 'null'
                to:
                  type:
                    - string
                    - 'null'
                delta:
                  type:
                    - number
                    - 'null'
                factor:
                  type:
                    - number
                    - 'null'
                target:
                  type:
                    - string
                    - 'null'
---
Parse each patch in `patches` into exact ordered atomic operations (set unused fields on each operation to `null`):
- `set`: `{kind: "set", key: "<key>", value: "<string>", from: null, to: null, delta: null, factor: null, target: null}`
- `rename`: `{kind: "rename", key: null, value: null, from: "<old>", to: "<new>", delta: null, factor: null, target: null}`
- `add`: `{kind: "add", key: "<key>", value: null, from: null, to: null, delta: <number>, factor: null, target: null}`
- `mul`: `{kind: "mul", key: "<key>", value: null, from: null, to: null, delta: null, factor: <number>, target: null}`
- `revert`: `{kind: "revert", key: null, value: null, from: null, to: null, delta: null, factor: null, target: "<p-XX>"}`

Do not compute final values — only parse each patch's declared operations faithfully in order.
