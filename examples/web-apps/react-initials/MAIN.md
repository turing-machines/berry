---
name: work
description: Make initials in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Form initials from the submitted name. Take the first letter of each whitespace-separated part, uppercase it, and join the letters in order. Return only the initials.
