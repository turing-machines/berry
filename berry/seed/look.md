---
model:
  class: generation
  modalities: {input: [text, image], output: [text]}
name: look
effects: none
wait: true
description: Look at pictures on a model that sees them and answer a question about them. For a picture that stands in your window as its address and a note that its contents are not shown.
parameters:
  type: object
  additionalProperties: false
  required: [question, pictures]
  properties:
    question:
      type: string
      description: What to find out from the pictures, in the person's words.
    pictures:
      type: array
      minItems: 1
      maxItems: 4
      items:
        type: string
        pattern: "^sha256:[0-9a-f]{12,64}$"
      description: The pictures, each by the sha256 reference your window spells for it.
---
The question is the first message; the pictures follow it as evidence. Answer
the question from what they show, in the language of the question: what stands
in them, the text they carry word for word where it matters, and what cannot be
made out. Say only what the pictures show. A picture that stands as a note
instead of the picture did not reach you: name it as not seen.
