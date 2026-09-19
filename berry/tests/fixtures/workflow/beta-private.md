---
model:
  class: generation
name: beta_private
description: Verify the private beta evidence.
parameters:
  type: object
  additionalProperties: true
tools: []
---
First invoke store with {"value":"BETA_PRIVATE"}. After its result,
load with from equal to the returned Address. After the load result, answer exactly BETA_PRIVATE_OK.
Use at most one tool invocation per response.
