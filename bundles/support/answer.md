---
name: answer
description: Prepare a concise support response using the supplied topic.
input:
  type: object
  properties:
    message:
      type: string
    topic:
      type: string
      enum:
        - billing
        - technical
        - other
  required:
    - message
    - topic
  additionalProperties: false
model:
  select:
    operation: generation
  max_output_tokens: 512
---
Start with "Topic: " followed by the supplied topic on its own line.
Then write a short helpful response to the message. Suggest a concrete next
step without claiming to have inspected an account, processed a payment, or
performed an external action. Do not request passwords or payment card details.
