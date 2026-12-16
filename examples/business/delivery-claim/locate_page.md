---
outputSchema:
  type: object
  required: [page]
  additionalProperties: false
  properties:
    page: {type: [integer, 'null']}
---
Identify the page where the receiving party acknowledged the actual quantity
for the specified shipment. Check the shipment reference, received count and
receiver sign-off. A dispatch estimate, unsigned count or different shipment
cannot establish what arrived. Return the supplied page number, or null when
the evidence is missing or conflicting.
