---
name: pipeline_start
description: Model-only flow witness pipeline_start
model:
  provider: openrouter
  id: deepseek/deepseek-v4.1-flash
  max_output_tokens: 4096
  effort: low
next: pipeline_finish
---
Return exactly HELLO, with no other text.
