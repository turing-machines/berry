---
name: resolve
description: Link extracted incidents and ownership records to answer multi-hop non-literal questions.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - questions
    - findings
  properties:
    questions:
      type: array
    findings:
      type: array
outputSchema:
  type: object
  additionalProperties: false
  required:
    - answers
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
---
Answer every question in `questions` by linking the extracted `findings` across their shared identifiers (chassis ID, badge ID, pod group, VLAN, etc.).

For each question return:
- `id`: question ID (`q1`, `q2`, ...)
- `answer`: concise answer explicitly naming the city, shared identifier, and owning team/system/integration
- `sources`: the 2 exact source paths (`[incidentSource, ownershipSource]`)
- `quotes`: the 2 exact verbatim quotes corresponding to those 2 sources
