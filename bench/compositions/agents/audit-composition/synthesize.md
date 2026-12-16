---
name: synthesize
description: Compare compact extracted facts across active documents to find contradictions and authoritative values.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - queries
    - documents
  properties:
    prompt:
      type: string
    queries:
      type: array
    documents:
      type: array
outputSchema:
  type: object
  additionalProperties: false
  required:
    - contradictions
    - authoritative
  properties:
    contradictions:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - entity
          - field
          - sourceA
          - valueA
          - quoteA
          - sourceB
          - valueB
          - quoteB
        properties:
          entity:
            type: string
          field:
            type: string
          sourceA:
            type: string
          valueA:
            type: string
          quoteA:
            type: string
          sourceB:
            type: string
          valueB:
            type: string
          quoteB:
            type: string
    authoritative:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - entity
          - field
          - value
          - source
          - quote
        properties:
          entity:
            type: string
          field:
            type: string
          value:
            type: string
          source:
            type: string
          quote:
            type: string
---
Analyze the compact extracted `facts` from active documents to answer `prompt` and `queries`.

Rules:
- If document B lists `supersedes: A`, then for any `(entity, field)` stated in B, B replaces A — do NOT report `(A, B)` as a contradiction, and use B's value as authoritative.
- Report a contradiction ONLY when two active documents state genuinely conflicting values for the same `(entity, field)` and neither supersedes the other.
- For each `(entity, field)` in `queries`, report its current authoritative value with exact `source` and `quote`.
- Preserve every `quote`, `quoteA`, `quoteB` verbatim from the input facts without paraphrasing.
