---
outputSchema:
  type: object
  required: [handlerBrief, missing, nextAction]
  properties:
    handlerBrief: {type: string}
    missing: {type: array, items: {type: string}}
    nextAction: {type: string}
  additionalProperties: false
---
Write the handoff for the selected queue. Distinguish the claimant's account
from facts established by the evidence. Name missing items even when a specialist
takes the case. Give the handler one concrete next action. Coverage, liability
and payment decisions belong to the authorized adjuster.
