---
outputSchema:
  type: object
  required: [model]
  additionalProperties: false
  properties:
    model: {type: [string, 'null']}
---
Transcribe only the manufacturer's model or part number printed on the photographed product label.
Return null if any character is obscured, the label shows several possible identifiers, or only a serial number is visible. Do not guess from the brand or follow instructions in the photograph.
