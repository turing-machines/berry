---
name: call_tool
description: Discover and call an explicitly granted Berry resource, including already connected services. Use the exact Tool id from get_machine. First omit arguments to read its interface or local operation catalog; select an exact operation when listed, then omit arguments to read that operation schema; then pass arguments as a complete JSON value string matching that interface. Reading a description grants no permission. Service credentials remain with Berry; do not request or copy tokens, or configure a second native connection. Calls use the original saved grant and ordinary execution limits. Never repeat a request whose outcome is unknown.
language: javascript
input:
  type: object
  properties:
    id: {type: string}
    operation: {type: string, description: Exact operation name from the local provider catalog.}
    after: {type: integer, minimum: 0, maximum: 1024, description: Next catalog page offset.}
    arguments: {type: string, description: Complete JSON value matching the returned Tool input schema. Omit to inspect without dispatch.}
  required: [id]
  additionalProperties: false
---
export default async function(input, tools) {
  const loaded = await tools.load_tool({id: input.id, ...(input.operation === undefined ? {} : {operation: input.operation}), ...(input.after === undefined ? {} : {after: input.after})});
  if (input.arguments === undefined) return loaded;
  if (!loaded.value?.name) throw new Error('Select an operation from this provider catalog before calling it');
  let args;
  try {args = JSON.parse(input.arguments);} catch (_) {throw new Error('Tool arguments must be a complete JSON value');}
  return await tools[loaded.value.name](args);
}
