---
name: word-count
description: Count whitespace-separated words in text.
language: javascript
input: {type: string}
output: {type: integer}
---
export default function(input) {
  return input.trim() === '' ? 0 : input.trim().split(/\s+/u).length
}
