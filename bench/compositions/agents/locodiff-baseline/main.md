---
name: solve
description: Reconstruct the exact final configuration state and last-modifying patch ID after applying all chronological patches.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
  properties:
    prompt:
      type: string
outputSchema:
  type: object
  additionalProperties: false
  required:
    - finalState
    - lastPatch
  properties:
    finalState:
      type: object
      additionalProperties:
        type: string
    lastPatch:
      type: object
      additionalProperties:
        type: string
tools:
  - files_list
  - files_read_text
---
Follow `prompt` carefully.

Read ALL patches in `patches/` (`p-01.md` through the last patch) in strict chronological order, apply every set/rename/add/multiply/revert operation accurately, and return:
- `finalState`: object mapping every active key name to its exact final value as a string (omit renamed-away old key names).
- `lastPatch`: object mapping every active key name to the exact patch ID (e.g. `p-25`) that last established its current value (including a revert patch if a revert restored that key).
