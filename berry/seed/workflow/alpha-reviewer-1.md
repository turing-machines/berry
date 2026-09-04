---
imports:
  - shared-evidence.md
---
Follow this three-state protocol exactly. If no load result is present, issue
only one load for the evidence address below. If a load result is present but
no store result is present, issue only one store with
data=414c5048415f534841524544 and edges containing exactly that evidence
address. If the store result is present, answer exactly ALPHA_SHARED_OK without
tools. Never issue load and store in the same response. Never answer before the
store result.
