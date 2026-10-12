# A2UI packaged forms adapter

This host adapter interprets A2UI v0.9.1 envelopes using the pinned official
schemas and a named Berry catalog, `urn:berry:a2ui:forms:1`. It implements a
finite packaged-document profile, not the entire Basic Catalog or a live A2A,
AG-UI or MCP transport. Upstream versions `v0.9` and `v0.9.1` are accepted;
actions emitted by this renderer use `v0.9.1`.

- `catalog.ts`: executable JSON Schema and producer capability descriptor
  `{supportedCatalogIds:["urn:berry:a2ui:forms:1"]}`. Catalog IDs are matched
  locally, never fetched. A producer must agree on this catalog explicitly.
- `protocol.ts`: schema admission, one active surface, component replacements,
  data updates and final tree validation. Wire IDs confer no machine authority.
- `data.ts`: one JSON Pointer implementation shared with the browser runtime.
- `html.ts` / `client.ts`: host-authored DOM renderer and ordinary `berryUI`
  client. Authored data is escaped JSON and DOM text, never executable source.
- `composition/ui-renderers.ts`: packaged resource → isolated site, registered
  by the normal host composition. No model or Control protocol branches.

## Installed catalog extension

`createA2UIRenderer(catalogs)` accepts explicit host-installed profiles. Each
profile supplies ID, version, schema, final-snapshot validation and a renderer,
plus readable component definitions. The parser selects only a registered ID
and validates its envelopes against that catalog. Profiles do not fetch code or
schemas from model-authored URIs. Unknown IDs and duplicate registrations fail.
The supplied profile owns its component semantics; using the A2UI envelope does
not establish support for another profile's props, functions or rendering.

The normal host still selects Berry forms. Other catalogs are an extension point,
not an assertion that the complete Basic Catalog is installed. The separate
json-render/shadcn adapter supplies a richer ready-made web component library.
`machine.ui.publish` exposes installed catalog documentation through ordinary `load`,
with exact descriptions and schemas owned by the renderer registration.

## Profile

Use native interface `format: a2ui`, an `index` referencing a packaged
`application/jsonl` or `application/x-ndjson` resource, and the ordinary exact
prepared handler declarations. The renderer pins contract version
`a2ui-0.9.1-berry-forms-1` in the publication. A document is a finite JSONL
sequence ending with one complete active surface; a change publishes another
ordinary Berry revision through `machine.ui.update` or `machine.ui.publish`. No live protocol
stream is implicitly opened.

The catalog has Text, Column, Row, Card, Divider, TextField, CheckBox, ChoicePicker and Button.
Children are static component IDs; Button contains one Text. Text/labels accept
strings or absolute `{path:"/key"}` bindings. TextField/CheckBox values are
writable bindings, missing values display empty/false. Button event context
accepts primitive literals and data paths. Functions, templates, arbitrary
markup, external assets, rich Markdown, secret fields and themes beyond `{}`
are absent from this catalog and rejected, not silently ignored.

The parser permits forward references during updates, then rejects missing
children, cycles, incompatible bindings or an incomplete root. Bounds: 256 KiB
source/state, 256 messages/components, 1,024 expanded nodes, depth 32. JSON
pointers use A2UI's `/` root convention and `~0`/`~1` escapes. Missing object
parents are created. Scalar traversal, sparse arrays, array deletion and root
deletion are explicitly unsupported by this dense-JSON profile.

Editing fields changes local view data only. A click submits the declared action
name with input `{message,metadata}`. `message` is the A2UI client action envelope
with the original timestamp, source component and resolved context. With
`sendDataModel:true`, metadata contains
`{a2uiClientDataModel:{surfaces:{[wireSurfaceId]:data}}}`; otherwise metadata is
`{}`. This is a Berry handler input convention, not an A2A envelope. Handler
schemas and domain checks remain responsible for validating untrusted input.
Client-supplied identities/data never authorize an action or choose an instance.

The existing parent outbox retains the exact input before dispatch. Explicit
recovery reuses it after remount/restart, including the old timestamp/model;
editing a field does not rewrite a pending event. Only a displayed terminal
result is acknowledged. Draft Save/Load uses revision-scoped versioned State;
there is no automatic persistence of edits and drafts are not domain records.
No credential or trusted-approval intake is provided.

## Evidence and boundary

`tests/a2ui.test.ts` checks official envelope validation, catalog refusals, tree
bounds, data invariants, packaging, ordinary handlers, grants and idempotence.
`npm run test:a2ui:ui` uses the actual exported client and isolated renderer:
editing produces no work; hostile text stays inert; draft and pending event
survive browser restart; a lost response is recovered without a second effect.
Run `npm run client:build` before this browser witness.

These tests establish this named profile. They do not establish interoperability
with every upstream renderer/producer, live streaming, native mobile rendering,
or the installed desktop five-success model-driven product gate.

Primary references: [protocol at the pinned revision](https://github.com/a2ui-project/a2ui/blob/a75c8b09a84a93dc83e313767869ad15a12d2cec/specification/v0_9_1/docs/a2ui_protocol.md)
and [schema provenance](schema/README.md). Upstream requires peers to agree on a
catalog; using these envelopes does not imply Basic Catalog support.

ChoicePicker supports bound array values, distinct option IDs and
`mutuallyExclusive` / `multipleSelection` variants. Both publication validation
and the host-authored renderer reject invalid selections. This is a form control;
it does not implicitly answer a conversational input request.
