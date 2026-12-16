---
name: work
description: Sort words in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Sort the whitespace-separated words in the submitted text alphabetically. Keep duplicates. Return the words separated by a comma and a space, with no surrounding text.
