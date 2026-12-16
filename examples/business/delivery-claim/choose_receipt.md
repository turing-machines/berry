---
outputSchema:
  type: object
  required: [index]
  additionalProperties: false
  properties:
    index: {type: [integer, 'null']}
---
Find the final receiving record in the supplied archive directory. Look for the receiving dock's PDF for the exact
shipment. A packing list or dispatch estimate describes what was sent.
Select the member index supplied by the archive tool. If the receiving record
cannot be identified uniquely, return null.
