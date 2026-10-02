---
name: maximum
description: Return the largest supplied number.
language: javascript
input:
  type: array
  items:
    type: number
output:
  type: number
---
export default values => Math.max(...values)
