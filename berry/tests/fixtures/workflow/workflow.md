---
model:
  class: generation
name: workflow
description: Run the nested concurrent audit workflow.
parameters:
  type: object
  additionalProperties: true
tools:
  - alpha_worker
  - beta_worker
  - reducer
---
Execute the audit exactly. First call `alpha_worker` and `beta_worker` in the
same response with argument {"job":"audit"}. After both results arrive, verify
their terminal texts are exactly ALPHA_COMPLETE and BETA_COMPLETE. Then call
`reducer` with {"results":["ALPHA_COMPLETE","BETA_COMPLETE"]}. After it returns
REDUCER_COMPLETE, invoke store with value {label: "WORKFLOW_ARTIFACT",
results: ["sha256:...", ...]}, containing exactly the three terminal
Addresses returned by those calls as reference strings. Use load with from equal
to "sha256:..." when reading a result. After
the store result is present, answer exactly WORKFLOW_COMPLETE without tools.
