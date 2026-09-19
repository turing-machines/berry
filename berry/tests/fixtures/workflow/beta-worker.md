---
model:
  class: generation
name: beta_worker
description: Run both beta reviewers concurrently.
parameters:
  type: object
  additionalProperties: true
tools:
  - beta_shared
  - beta_private
---
Call `beta_shared` and `beta_private` in the same response with
{"branch":"beta"}. After both results arrive, answer exactly BETA_COMPLETE only
if their terminal texts are BETA_SHARED_OK and BETA_PRIVATE_OK.
