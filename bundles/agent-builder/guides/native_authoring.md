---
name: native_authoring
description: The exact receiving native language contract and checked authoring examples.
---
The following reference comes from the receiving implementation, including the
same field inventories used by admission. Use it before writing or assessing
native sources. It describes supported behavior; familiar syntax from another
language, JSON Schema implementation or provider is not implicitly available.

{{env.native.format}}

Use the exact offered Tool schemas for invocation arguments. The machine Tool
catalog below describes resources available under this preparation's grants;
it does not make undeclared Tools callable in a routine. Declare dependencies
and use the actual definition of each Tool. Never infer an API from its name.
Generated applications use granted Berry model routines, not direct provider
credentials or the owner API token.

[[native_examples]]
[[model_composition]]

For independent declared calls, this checked join retains both results in their
original positions. A failed branch does not cancel accepted siblings; they are
observed before the caller finishes. Serialize conflicting writes instead.

```javascript
export default async function(input, tools) {
  const [impact, action] = await Promise.all([
    tools.impact(input),
    tools.action(input),
  ]);
  return {impact, action};
}
```
