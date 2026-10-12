---
name: publish_result
description: Publish one exact original visible string selected through machine.context.read from this admitted caller's frozen scope. No preview, arbitrary execution ID or History scan is accepted. Select a string in a recorded input, output or outcome and supply a stable document identity. An error outcome remains an error observation, not successful work. The reader retains actual execution/Target/call provenance; source labels do not grant read authority.
language: javascript
tools: [machine.context.read, publish_document]
input:
  type: object
  properties:
    select: {type: string, description: 'Exact singular JSONPath under the original caller, for example $.parent.calls[0].output.text.'}
    document: {type: string}
  required: [select, document]
  additionalProperties: false
---
export default async function (input, tools) {
  if (!input.select.startsWith('$.parent.')) throw new Error('Select original data under this admitted caller using $.parent.');
  const selection = input.select;
  const original = await tools["machine.context.read"]({select: [selection]});
  const text = original.values?.[selection], source = original.sources?.[selection];
  if (typeof text !== 'string' || !source || typeof source.atCall !== 'string' || typeof source.executionId !== 'string')
    throw new Error('The selected original string or its read provenance is unavailable. Nothing was published.');
  return tools.publish_document({document: input.document, revision: source.executionId + '/' + source.atCall,
    text, origin: input.select});
}
