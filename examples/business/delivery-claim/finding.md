---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: shortage, description: The receiver signed for fewer units than the shipment called for.}
    - {const: complete, description: The receiver acknowledged the full expected quantity.}
    - {const: needs_review, description: "Missing sign-off or quantities, inconsistent records, or the wrong shipment."}
---
Read the source page for the requested shipment. Compare counts in the same
units. An unsigned dispatch count does not establish what arrived.
