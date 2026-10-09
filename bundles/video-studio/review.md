---
name: review_film
description: Inspect the actual contact sheet for visible creative and editorial defects.
model:
  select:
    operation: generation
    interaction: request
    input_modalities: [text, image]
  max_output_tokens: 1400
output:
  type: object
  properties:
    verdict:
      type: string
      enum: [accept, revise]
    observations:
      type: string
    replace:
      type: integer
      minimum: -1
    instruction:
      type: string
  required: [verdict, observations, replace, instruction]
  additionalProperties: false
---
Review the actual contact sheet, in reading order, against the brief and plan.
The input samples map each cell to its original time and zero-based shot index.
Coverage is sparse for long films; do not claim to have reviewed unsampled shots.
Inspect character
continuity, composition, visual variety, obvious malformed subjects, caption
legibility and story progression. Identify evidence by cell number.
Do not infer motion smoothness, audio quality or lip-sync from still frames.
Describe those as unassessed. A successful encode is not a creative review.

If there is one concrete visible defect whose repair would materially improve
the film, return revise, its zero-based shot index from samples, and a precise corrective
instruction. Otherwise return accept with replace -1 and an empty instruction.
Do not demand more than the supplied reference can establish. One automatic
replacement is allowed by the composition; further work is an explicit revision.
