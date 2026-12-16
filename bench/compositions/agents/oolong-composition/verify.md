---
name: verify
description: Independently verify retracted or low-confidence incident classifications.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - incidents
  properties:
    incidents:
      type: array
outputSchema:
  type: object
  additionalProperties: false
  required:
    - items
    - revisionsCount
  properties:
    items:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - id
          - rootCause
          - retracted
          - confidence
        properties:
          id:
            type: string
          rootCause:
            type: string
            enum:
              - memory_leak
              - deadlock
              - clock_skew
              - auth_bypass
          retracted:
            type: boolean
          confidence:
            type: string
            enum:
              - high
              - low
    revisionsCount:
      type: integer
      minimum: 0
---
Independently re-read every incident in `incidents` and verify both `rootCause` and `retracted` against the raw text.
Correct any misclassified `rootCause` or `retracted` flag and set `revisionsCount` to the number of corrections made relative to `proposed`.
