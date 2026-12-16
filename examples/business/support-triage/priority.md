---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: incident, description: Corroborated active service failure affecting customers.}
    - {const: investigate, description: Reported degradation with insufficient corroboration or an unclear cause.}
    - {const: scheduled, description: Planned editorial or service change without an active failure.}
---
Decide the urgency from the reported impact and supporting observations. A shared
error code and a matching failing probe can corroborate the same incident.
