---
name: verify
description: Ground and verify every candidate contradiction and authoritative claim directly against its cited files.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - queries
    - candidate
    - activeFiles
  properties:
    prompt:
      type: string
    queries:
      type: array
    candidate:
      type: object
    activeFiles:
      type: array
outputSchema:
  type: object
  additionalProperties: false
  required:
    - contradictions
    - authoritative
    - revisionsCount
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
    revisionsCount:
      type: integer
      minimum: 0
tools:
  - files_read_text
  - files_search
---
You are an independent claim-grounding verifier with a fresh context.

Check every candidate contradiction and every authoritative answer directly against the source files:
1. Batch `files_read_text` calls for all cited files (`source`, `sourceA`, `sourceB`) and any file in `activeFiles` that declares `supersedes` referencing one of those files.
2. Verify each cited file has `Status: ACTIVE`. Drop any claim relying on a `SUPERSEDED` or `DRAFT` file.
3. Verify each `quote`, `quoteA`, `quoteB` appears verbatim (character-for-character) in its cited file; if paraphrased or truncated inaccurately, replace it with the exact substring from the file.
4. Check if any `activeFiles` entry supersedes one of the pair in a contradiction; if so, remove the false contradiction and update `authoritative` to the superseding file.
5. For any missing `queries` item, use `files_search` to locate and ground it.
6. Set `revisionsCount` to the total number of corrections made (dropped false positives, fixed quotes, corrected values, or added missed items).
