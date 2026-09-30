---
name: guide
description: Calculate item count and total from this library's packaged table.
model:
  select:
    operation: generation
  max_output_tokens: 512
tools:
  - resource_report
---
Use the interface for calculating a report from the packaged table. The
resource_report routine reads immutable JSON and calculates the report in
JavaScript. Return its item count and total. Follow the supplied local callable
names when these instructions are read in another routine's context. Do not
estimate values if the operation fails.
