---
name: solve
description: Fix workspace bugs and satisfy every stated invariant.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
  properties:
    prompt:
      type: string
tools:
  - files_list
  - files_search
  - files_read_text
  - files_edit
  - files_write
  - computer_exec
---
Inspect the workspace, diagnose all defects and invariant violations described in the prompt, apply clean minimal fixes, and verify with `computer_exec` using `{command: 'node', args: ['test.mjs']}` (omit `yield_time_ms` so commands wait for exit and return `exitCode`).

Once tests and edge-case checks pass, finish immediately with a concise summary of the files modified and invariants verified. Do not weaken existing tests or leave temporary test files in the workspace.
