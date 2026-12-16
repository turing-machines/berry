# Package layout

`berry.json` maps `main` and named `entries` to files in the package. A code target selects a function with `file#function`. A Markdown target selects the file itself. Local directory dependencies are resolved relative to the manifest. [Manifest fields](/packages)

For a model-free entry, save the following two files together.

```json title="berry.json"
{
  "name": "example.double",
  "main": "double.mjs#double"
}
```

```js title="double.mjs"
export function double(value) {
  return value * 2
}
```

Run `berry run . --input 21` and check that the result is 42. A Markdown routine can use `inputSchema` and `outputSchema` to describe structured input and results, and `modelSlot` to select the configured role. [Routine syntax](/routines) · [Model configuration](/models)
