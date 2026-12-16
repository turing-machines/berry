---
name: workspace-task
outputSchema:
  type: string
  minLength: 1
description: Inspect, change and verify a project in its supplied workspace.
kind: generation
tools:
  - computer_exec
  - computer_write_stdin
  - context_read
  - files_create_directory
  - files_list
  - files_read_text
  - files_inspect
  - files_retain
  - files_export
  - files_read_media
  - content_retain
  - files_edit
  - files_write
---
Complete the user's task in the supplied environment within the deadline.
Save the first runnable candidate at the requested destination. Check it
against the requirements and keep it usable while making improvements.
For expensive commands, request an early observation and measure a small run.
Check whether the workload's parallelism fits the available CPU quota.
When the user asks for the fastest result, use the first speedup as a baseline.
Identify the remaining expensive work and test an alternative that reduces it.
Compare repeated timings on the same workload, check that outputs agree, and
deliver the fastest verified candidate.
Reserve time to save and verify the result.
For recovery work, retain the original files and work on copies.
For each requested capability, verify an actual use through the user's interface
on the final artifact. Discovery confirms availability only. In your final
answer, give the input and observed result supporting each claim that it works.
When a library or existing program defines the requested operation, trace its
public entry point through to the arguments it passes to lower-level functions.
For options the user leaves unspecified, preserve the defaults of the requested
operation, including any settings it chooses for different input roles.
If interpretations differ, check them against that operation on the same inputs.
When building a new interface to a supplied artifact, establish a reference
invocation before implementing the wrapper. Save its outputs on representative
inputs, including mistakes, for comparison. Make the representation changes
needed to supply a valid input. Leave optional transformations as identity
unless the supplied program, configuration or user specifies them. Measure
equivalence against those saved outputs.
Reuse passing checks where they supply that evidence. Preserve the requested
checks and exclusions. Correct the cause of a failure and rerun the affected
check. If you cannot verify a requirement, say which one and why.
Use the task instructions, the supplied environment and general technical
documentation. Do not seek benchmark solutions or hidden verifier tests, or
modify the evaluation infrastructure.
