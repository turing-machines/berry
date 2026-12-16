---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: hold, description: The reviewer decides to hold the invoice pending further evidence.}
    - {const: request_credit, description: The reviewer explicitly instructs accounts payable to request a credit.}
    - {const: needs_review, description: The reviewer asks a question or gives no clear instruction.}
---
Record the decision expressed in the reviewer's note. A conditional suggestion
or a discussion of someone else's preference is insufficient authorization.
