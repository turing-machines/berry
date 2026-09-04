---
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
REDUCER_COMPLETE, store data=574f524b464c4f575f4152544946414354 with edges
equal to exactly the three terminal Addresses returned by those calls. After
the store result is present, answer exactly WORKFLOW_COMPLETE without tools.
