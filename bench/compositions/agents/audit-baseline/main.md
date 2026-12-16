---
name: audit
description: Audit workspace documents for active contradictions and authoritative parameter values.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - queries
  properties:
    prompt:
      type: string
    queries:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - entity
          - field
        properties:
          entity:
            type: string
          field:
            type: string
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
tools:
  - files_list
  - files_search
  - files_read_text
---
Audit the workspace documents to answer the prompt and every requested `(entity, field)` query.

Rules:
- Read all relevant documents in the workspace (`docs/`).
- Ignore documents marked `Status: SUPERSEDED` or `Status: DRAFT` when identifying active contradictions and authoritative values. Only `Status: ACTIVE` documents count as authoritative.
- If an active amendment explicitly supersedes a specific `(entity, field)` from an older document (citing `Supersedes: <file>`), that superseded value is NOT an active contradiction — use the newer active value as authoritative.
- An active contradiction exists ONLY when two `Status: ACTIVE` documents state conflicting values for the same `(entity, field)` and neither supersedes the other.
- Every `source`, `sourceA`, `sourceB` must be the workspace-relative file path (e.g. `docs/doc-01.md`).
- Put only the concise parameter value in `value`, `valueA`, `valueB` (e.g. `16MB`, `$10`, `21 days`).
- Every `quote`, `quoteA`, `quoteB` must be the full policy bullet/sentence copied verbatim from the cited file.
- Return only verified findings matching the output schema.
