// Framing and request/reply policy belong to authored code, outside the machine.
export const serviceRoutine = (name = 'receiver', expression = 'input') => [
  {path: `${name}.md`, content: String.raw`---
name: ${name}
description: Receive newline-delimited requests from an independently owned process.
language: javascript
input:
  type: object
  properties:
    service: {type: string}
    count: {type: integer}
  required: [service, count]
output: {type: array, items: {}}
tools: [machine.service.connect, machine.service.write, answer]
port:
  input: true
  output: false
  limits: {messages: 2048, bytes: 8388608, pending: 128}
---
export default async function(input, tools, context) { const {connection} = await tools["machine.service.connect"]({id:input.service});
  let buffer='', closed=false; const values=[];
  while(values.length < input.count) {
    const end=buffer.indexOf('\n');
    if(end < 0) {
      if(closed) throw new Error('Service connection closed');
      const {content:value}=await context.receive();
      if(value.closed) closed=true;
      if(value.output) buffer+=value.output.stdout;
      continue;
    }
    const request=JSON.parse(buffer.slice(0,end)); buffer=buffer.slice(end+1);
    const result=await tools.answer(request); values.push(result);
    await tools["machine.service.write"]({connection,chars:JSON.stringify({result})+'\n'});
  }
  return values; }`},
  {path: 'answer.md', content: `---
name: answer
description: An independently replaceable computation.
language: javascript
input: {}
output: {}
---
export default function(input) { return ${expression} }`},
]
