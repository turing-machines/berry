---
name: calculate
description: Calculate two independent results through child routines.
language: javascript
input:
  type: array
  items:
    type: number
tools:
  - sum
  - maximum
---
export default async function(input, tools) {
  const [sum, maximum] = await Promise.all([tools.sum(input), tools.maximum(input)])
  return {sum, maximum}
}
