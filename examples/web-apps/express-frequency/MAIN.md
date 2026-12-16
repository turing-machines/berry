---
name: work
description: Count occurrences in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Count how often each word occurs in the submitted text, ignoring case and punctuation. List the lowercase words in order of first appearance. Format each entry as word: count and separate entries with a comma and a space. Return only the list.
