---
name: classify
description: Classify a small batch of incident reports into latent root-cause classes and retraction status.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - incidents
  properties:
    incidents:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - id
          - content
        properties:
          id:
            type: string
          content:
            type: string
outputSchema:
  type: object
  additionalProperties: false
  required:
    - items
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
---
Classify EVERY incident in `incidents` strictly from its prose symptoms:
- `memory_leak`: unbounded RAM/RSS/heap/file-descriptor growth, retained buffers/listeners, or OOM termination.
- `deadlock`: threads/workers frozen permanently on mutual/cyclic locks or barrier/lease circular waits.
- `clock_skew`: wall-time jumps, NTP drift, negative heartbeat intervals, or premature timestamp/lease expiry.
- `auth_bypass`: unprivileged access to admin routes, ACL normalization bypass, missing scope check, or cross-tenant cached reply leak.

Set `retracted: true` ONLY if the incident text explicitly states it was a retracted chaos drill, synthetic replay, or non-incident to exclude from active metrics; otherwise `false`.
Set `confidence: "low"` if any aspect is ambiguous, else `"high"`.
