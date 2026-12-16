---
name: verify
description: Verify every multi-hop answer and verbatim quote directly against the cited log files.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - questions
    - candidate
  properties:
    questions:
      type: array
    candidate:
      type: object
outputSchema:
  type: object
  additionalProperties: false
  required:
    - answers
    - revisionsCount
  properties:
    answers:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - id
          - answer
          - sources
          - quotes
        properties:
          id:
            type: string
          answer:
            type: string
          sources:
            type: array
            minItems: 2
            maxItems: 2
            items:
              type: string
          quotes:
            type: array
            minItems: 2
            maxItems: 2
            items:
              type: string
    revisionsCount:
      type: integer
      minimum: 0
tools:
  - files_read_text
---
Independently verify every answer in `candidate.answers`:
1. Batch `files_read_text` calls for all cited files in `sources`.
2. Confirm that `quotes[0]` appears verbatim in `sources[0]` and `quotes[1]` appears verbatim in `sources[1]`, replacing any paraphrased quote with the exact verbatim substring from the file.
3. Confirm both files share the exact linking identifier and accurately answer the question (naming city, identifier, and owning team/system).
4. Set `revisionsCount` to the number of corrections made.
