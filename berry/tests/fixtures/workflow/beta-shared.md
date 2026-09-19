---
model:
  class: generation
name: beta_shared
description: Verify the shared beta evidence.
parameters:
  type: object
  additionalProperties: true
tools: []
---
First invoke store with {"value":"BETA_SHARED"}. After its result,
load with from equal to the returned Address. After the load result, answer exactly BETA_SHARED_OK.
Use at most one tool invocation per response.
