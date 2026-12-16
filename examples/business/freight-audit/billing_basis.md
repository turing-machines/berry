---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: bill, description: One fee for the entire bill of lading regardless of equipment count.}
    - {const: container, description: One fee for each piece of equipment.}
    - {const: day, description: One fee per container per chargeable calendar day after free time.}
    - {const: unresolved, description: "The charging unit is missing, conditional on unknown facts, or outside these rules."}
---
Which billing unit does this tariff clause authorize? An explicit exception or
amendment controls. A reference to several containers does not itself price them individually.
