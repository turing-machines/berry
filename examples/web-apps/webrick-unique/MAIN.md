---
name: work
description: Remove duplicates in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Remove repeated whitespace-separated words from the submitted text. Preserve the spelling and order of each word's first appearance. Return only the remaining words separated by single spaces.
