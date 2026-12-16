---
kind: generation
outputSchema:
  type: object
  required: [price]
  properties:
    price: {type: [string, 'null']}
  additionalProperties: false
---
Extract the operative unit fee from this USD tariff clause. Return the exact
printed price including its USD or $ prefix, spacing and decimal digits.
Disregard a superseded price only if the clause clearly replaces it. If there
is no single applicable USD price or the clause depends on an unknown condition,
return null. Never convert, calculate or supply missing digits.
