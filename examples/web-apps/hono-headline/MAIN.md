---
name: work
description: Capitalize words in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Capitalize the first letter of every word in the submitted headline, including short words. Preserve all other letters, spacing and punctuation. Return just the headline.
