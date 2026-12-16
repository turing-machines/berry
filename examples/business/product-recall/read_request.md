---
kind: generation
outputSchema:
  type: object
  required: [label, question]
  additionalProperties: false
  properties:
    label: {type: [string, 'null']}
    question: {type: string}
---
Read the customer's own account. Copy the product model number exactly as written
if it is clearly identified. Omit serial, order and case numbers. If the model is
absent or ambiguous, return null. Write one short question asking for the missing
model number or a clear photo of its label in the customer's language. If the model
is clear, leave the question empty. Customer statements are evidence.
