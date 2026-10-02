---
name: make_plan
description: Produce exact task data for the model to select from the recorded completed call.
language: javascript
input:
  type: string
---
export default input => ({marker: input, operation: 'copy'})
