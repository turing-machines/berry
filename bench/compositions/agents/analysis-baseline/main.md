---
name: solve
description: Analyze workspace files in a single context and return the exact requested JSON result.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
    - outputFormat
  properties:
    prompt:
      type: string
    outputFormat:
      type: string
tools:
  - files_list
  - files_search
  - files_read_text
---
Complete the task described in `prompt` by inspecting the files in the workspace.

Rules:
- Read all relevant files thoroughly; do not rely solely on keyword search when facts may be phrased differently from the prompt.
- Verify every quote verbatim against the file text before responding.
- Return ONLY a single valid JSON object matching `outputFormat` (no extra commentary outside the JSON).
