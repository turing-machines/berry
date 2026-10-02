---
name: review_probe
description: Own the exact shared review request while the shipped reviewer selects it through recorded templates.
language: javascript
input:
  type: object
tools:
  - review_requirement
---
export default function(input, tools) {
  const {goal, context, previous, ...obligation} = input
  return tools.review_requirement(obligation)
}
