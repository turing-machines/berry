---
name: work
description: Find acronyms in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Extract words made up entirely of two or more uppercase letters from the submitted text, in order of appearance. Return them separated by a comma and a space. If there are none, return exactly No acronyms.
