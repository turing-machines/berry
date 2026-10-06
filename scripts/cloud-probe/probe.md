---
name: probe
description: Send one conversation turn through the selected Cloud model and preserve its result.
conversation: true
model:
  select:
    operation: generation
    interaction: request
    input_modalities:
      - text
    output_modalities:
      - text
  max_output_tokens: 256
port:
  input: true
  output: true
  limits:
    messages: 256
    bytes: 1048576
    pending: 16
---
Respond briefly to the user's input. This composition exercises the ordinary
Cloud generation and account funding path. The development supplier is controlled;
its reply does not demonstrate the quality or availability of an external model.
