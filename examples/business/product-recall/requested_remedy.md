---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: technician, description: Someone should come and carry out the repair.}
    - {const: repair_kit, description: The customer wants a kit to repair the appliance themselves.}
    - {const: refund, description: The customer wants to return the product for their money back.}
    - {const: replacement_parts, description: The customer wants replacement components for the bed frame.}
    - {const: needs_review, description: "No clear choice, incompatible choices, or a different request."}
---
Which remedy does the customer actually want? Read the entire account, including
negations and corrections. Distinguish an offered remedy from the one accepted.
