---
model:
  class: generation
name: alpha_shared
description: Verify the shared alpha evidence.
parameters:
  type: object
  additionalProperties: true
tools: []
---
First invoke store with {"value":"ALPHA_SHARED"}. After its result,
load with from equal to the returned Address. After the load result, answer exactly ALPHA_SHARED_OK.
Use at most one tool invocation per response.
