# llmjson

A schema-constrained JSON state reducer driven by a model. Independent of Berry,
providers, persistence and application policy. It imports only its own files and
is exported as `berry-machine/llmjson`; the directory can also be extracted into
a separate library without a runtime dependency on Berry.

```text
schema + state + observation + instructions
  → prepare → generate → apply + validate → revision
```

The caller supplies two capabilities:

- `validate(value, schema)` rejects invalid schema definitions and values. It
  must synchronously return `undefined` on success and throw on failure or
  unsupported constraints; boolean predicates require an adapter that throws on
  false. It must not coerce values, fill defaults, or mutate arguments. Schema
  dialect and implementation belong to the caller. Berry can supply
  `schemaDefinition` followed by `validateSchema`.
- `generate(prepared, signal)` submits the complete prepared request to a model
  and returns a decoded JSON value. It must respect caller cancellation and
  deadlines. Provider text parsing and native structured-output adaptation stay
  at this boundary. There is no SDK, parser, fallback model or retry loop here.

```ts
import { fold, type Validate, type Generate } from "berry-machine/llmjson"

async function reviseInventory(validate: Validate, generate: Generate) {
  return fold({
    schema: {
      type: "object", additionalProperties: false, required: ["stock"],
      properties: {
        stock: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
      },
    },
    state: { stock: { tea: 2 } },
    observation: "Received three more units of tea.",
    instructions: "Maintain current stock from inventory reports.",
  }, { validate, generate })
}
```

The model receives `prepared.instructions`, `prepared.input` (schema, current
state, observation), and `prepared.returns` (the result schema). One valid answer:

```json
{
  "operations": [{ "op": "set", "path": ["stock", "tea"], "value": 5 }],
  "reason": "The delivery increases tea stock from two to five."
}
```

`fold` returns `{state, changed, operations, reason}`. `changed` is computed from
the actual values, independent of key order and the model's explanation. Empty
operations require a reason and are a valid no-change decision. Malformed output,
invalid paths and schema violations throw; none becomes a successful no-op.

## Update laws

- `set`: replace the root at `[]`, add/replace an object key, or replace an
  existing array position. No implicit creation of parent containers.
- `remove`: delete an existing object key. `null` is a value, not deletion.
- `splice`: replace a contiguous array range at an explicit index. Index may
  equal array length to append; the deletion range must fit exactly.
- Paths contain literal string object keys and nonnegative integer array
  positions. Strings such as `"0"`, `"a/b"` and `"__proto__"` are ordinary own
  object keys. Array positions are numbers. Inherited members are never read.
- Operations run in order on a private candidate. The entire final state must
  satisfy its schema; intermediate states need not. One invalid operation or
  final state rejects the entire proposal. Nothing is partially published.
- Input and output are detached, recursively frozen JSON values. Invalid JSON
  values (including cycles, sparse arrays, accessors and nonfinite numbers) are
  refused, not serialized away. JSON nesting is bounded to 128 levels.

## Host boundary

`render(state, schema)` provides a one-way Markdown view of the same JSON. It
uses the schema's `title` and `description` annotations, declared property order,
`additionalProperties` for named maps and `items` for collections. Only present
values are rendered; zero, false, null and empty collections remain visible.
Field descriptions are emitted once for repeated records. Markdown punctuation
in values is escaped. This does not validate, change or persist the state, and
it does not implement schema reference resolution or replace the original JSON.

An application can keep its schema in a separate data file and supply that same
value to `prepare`, its validator and `render`. The writer then receives field
meanings alongside structural constraints; the reader gets labelled values and
those meanings instead of a dense serialized object. The library owns no domain
schema, filesystem loader or user-profile fields.

`prepare(request, validate)` and `apply(prepared, output, validate)` expose the
same stages separately. This lets a host record a request, invoke an ordinary
routine through its execution system, and admit the result later. `fold` is the
convenience composition for hosts with an injected generator. A Berry integration
must use recorded routine execution, not create a second provider execution path.

There is no read-current or save operation in this library. The owner loads its
snapshot before preparation, retains its revision identity, and compares that
identity at publication. A conflict requires a new fold against the new snapshot;
replaying a stale patch is not conflict resolution. A returned revision is a
candidate value, never a persistence receipt, factual proof or action authority.

Application schemas, evidence conventions, prompt instructions and projection
budgets belong to the caller. Numeric confidence, expiry, ranking, deduplication
and retention are not built into the update algebra. State size, observation
size, operation count and execution deadlines are host limits.

## Relation to OLD

This re-expresses OLD's `core/frame` and `core/fold` as one JSON update algebra.
It retains explicit prior state, model-proposed changes and deterministic
application. The old slot classes, format coercion, partial mutation, automatic
eviction, ambient time, storage services and reflection prompts are not copied.
Named maps, sequences and text are ordinary JSON. Validation and interpretation
of those values come from the caller's schema and instructions. No legacy readers
or alternate persisted representation are introduced.

Berry's `composition/reflection.ts` uses prepare/apply around an ordinary private
routine and commits through the understanding writer. The library's tests
establish reduction and admission laws; `npm run eval:reflection -- <model>`
separately checks semantic behavior through the live routine and writer.
