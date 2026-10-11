---
name: delivered_sample
description: Return the supplied text unchanged. It exists so that an accepted delivery decision has a real preparation to install.
language: javascript
input:
  type: string
output:
  type: string
---
export default function(input) {
  return input
}
