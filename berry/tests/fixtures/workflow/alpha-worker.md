---
model:
  class: generation
name: alpha_worker
description: Run both alpha reviewers concurrently.
parameters:
  type: object
  additionalProperties: true
tools:
  - alpha_shared
  - alpha_private
---
Call `alpha_shared` and `alpha_private` in the same response with
{"branch":"alpha"}. After both results arrive, answer exactly ALPHA_COMPLETE
only if their terminal texts are ALPHA_SHARED_OK and ALPHA_PRIVATE_OK.
