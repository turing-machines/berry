---
name: text-report
description: Report the exact word count of the supplied text.
language: javascript
input: {type: string}
output: {type: string}
tools: [word-count]
---
export default async function(input, tools) {
  return 'Words: ' + await tools['word-count'](input)
}
