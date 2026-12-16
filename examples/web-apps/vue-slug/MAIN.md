---
name: work
description: Create slug in the submitted text.
outputSchema:
  type: string
  pattern: '^[^\r\n]*$'
---
Turn the submitted title into a URL slug. Use lowercase ASCII letters and digits, remove accents, and replace each run of separators with one hyphen. Omit leading and trailing hyphens. Return only the slug.
