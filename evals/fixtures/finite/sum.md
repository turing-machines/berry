---
name: sum
description: Sum the supplied numbers.
language: javascript
input:
  type: array
  items:
    type: number
output:
  type: number
---
export default values => values.reduce((sum, value) => sum + value, 0)
