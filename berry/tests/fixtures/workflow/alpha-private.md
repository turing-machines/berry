---
model:
  class: generation
name: alpha_private
description: Verify the private alpha evidence.
parameters:
  type: object
  additionalProperties: true
tools: []
---
First invoke store with {"value":"ALPHA_PRIVATE"}. After its result,
load with from equal to the returned Address. After the load result, answer exactly ALPHA_PRIVATE_OK.
Use at most one tool invocation per response.
