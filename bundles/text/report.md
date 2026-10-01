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

Pass the original text unchanged, including whitespace and punctuation, because
the tool owns the counting rule. Wait for the actual result before producing the
required line. If the tool does not return a usable count, report that failure
rather than inventing N. A successful answer contains only the prescribed line,
with no explanation, Markdown or additional counting assumptions.
