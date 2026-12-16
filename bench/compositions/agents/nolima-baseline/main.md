---
name: solve
description: Answer multi-hop operational questions with zero lexical overlap against buried log narratives.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - questions
  properties:
    prompt:
      type: string
    questions:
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
tools:
  - files_list
  - files_search
  - files_read_text
---
Answer every question in `questions` by inspecting ALL operational journal logs in `docs/`.

Important:
- The logs do NOT share literal keywords with the questions (e.g. a log names a specific city, chassis/badge/pod/VLAN ID, and technical symptom rather than high-level labels). Keyword search alone will miss relevant logs — inspect the documents thoroughly!
- Every question requires linking TWO separate documents (one describing the incident/location/identifier, another mapping that identifier to its owning team/system).
- For each question return `id`, a concise `answer` naming the city, hardware/identifier, and owning team/system, `sources` (exact 2 workspace-relative paths `docs/log-XX.md`), and `quotes` (the 2 exact verbatim sentences copied from those 2 files).
