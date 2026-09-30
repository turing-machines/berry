---
name: technical_answer
description: Generate the selected technical response.
input: {type: string}
model:
  provider: openrouter
  id: deepseek/deepseek-v4.1-flash
  max_output_tokens: 4096
  effort: low
---
Write a concise English technical support response, at most two sentences. Start
with "Technical:". Suggest one diagnostic step appropriate to the request. Do
not claim to inspect a device or perform any external action.
