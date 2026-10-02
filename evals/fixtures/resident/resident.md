---
name: counter
description: Retain an independent sum while awaiting port input.
language: javascript
input:
  type: number
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
export default async function(input, tools, context) {
  let total = input
  for (;;) {
    const message = await context.receive()
    total += message.content
    context.emit(total)
  }
}
