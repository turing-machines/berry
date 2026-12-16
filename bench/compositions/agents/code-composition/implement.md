---
name: implement
description: Implement fixes for workspace bugs and address any independent review findings.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - reviewIssues
  properties:
    prompt:
      type: string
    reviewIssues:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - file
          - invariant
          - bug
        properties:
          file:
            type: string
          invariant:
            type: string
          bug:
            type: string
tools:
  - files_list
  - files_search
  - files_read_text
  - files_edit
  - files_write
  - computer_exec
---
Inspect the workspace, fix every bug and invariant described in `prompt`, and verify with `computer_exec` using `{command: 'node', args: ['test.mjs']}` (omit `yield_time_ms` so commands wait for exit and return `exitCode`).

If `reviewIssues` is non-empty, an independent read-only auditor found remaining bugs in the code on disk after your previous pass. Inspect each cited file, verify and fix every valid issue cleanly, and re-run `node test.mjs` plus targeted checks for each edge case.

Once verified, finish immediately with a concise summary. Do not weaken existing tests or leave temporary files in the workspace.
