---
name: language-report
description: Count the supplied words and report the result.
model:
  select:
    operation: generation
    input_modalities:
      - text
    output_modalities:
      - text
  max_output_tokens: 256
tools:
  - word-count
---
Call word-count with the supplied text. Use its result to answer exactly
"Words: N", replacing N with the count. Do not estimate the count yourself.
