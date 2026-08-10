# User tools: create, update, delete

A tool is one binding plus one implementation. The binding key
`tools/<name>` carries the caller-facing descriptor; `address` names the
implementation — a program or a standing prompt already in the graph.
Nothing else exists: no registry, no install step, no separate removal
gesture. Whoever holds the binding holds the tool.

The name is the key suffix: lowercase `a-z0-9_-`, starting with a
letter. `sys_*` is reserved hardware. The descriptor carries no `name`
field of its own — the key is the one name.

## The one complete shape

```json
{
  "key": "tools/<name>",
  "value": {
    "description": "what it does, what the input means, what comes back",
    "input": {
      "type": "object",
      "properties": {
        "<field>": { "type": "string", "description": "what this field is" }
      },
      "required": ["<field>"],
      "additionalProperties": false
    }
  },
  "address": "code/<name>"
}
```

Copy this shape into one `sys_bind` call. `input` is one JSON-Schema
object: `required` is an ARRAY of property names, `additionalProperties`
is a boolean — never the string `"false"`. The value may also declare
how a program's output lands: `stream` + `mediaType` for raw bytes,
`files: true` for file units, `tree: true` for one manifest — the
machine instruction has the details.

## Create

For an implementation that already stands in the graph, skip to Adopt.

1. Produce the implementation. A program: `write_file` it into the
   workspace — the result's `files` field already names the block its
   bytes stand at — or emit one `#!` text as your message. A prompt:
   emit the standing text as your message.
2. `sys_ref` it under `code/<name>` — the movable name.
3. `sys_bind` the shape above, in the same output.

## Adopt

When the implementation already stands in the graph — an imported
closure, an earlier revision, another head's output — there is nothing
to produce. Never retype what stands: a byte-identical copy collapses
into the same block and buys nothing, and a near-copy drifts. Adopt by
addressing:

1. `sys_ref` the existing block under `code/<name>`.
2. `sys_bind` the shape above, in the same output.

A closure arrival lists the binding records it brought under
`bindings`. A binding is trajectory-local and never takes effect from
an import: `sys_read` the record for the descriptor, and take the
implementation from the entry's `target` — it names the block the
source wiring actually ran. A movable name inside the record does not
travel, so never bind an imported `code/<name>` you have not created:
`sys_ref` the target under your own `code/<name>`, then `sys_bind`,
in one output.

Bind `address` by the ref name when the tool should follow future
revisions; bind `address` by digest (`sha256:…`) to pin one revision
forever. The name is almost always the right choice.

## Call it — that is the test

The tool is callable by name from your NEXT output, like any other
tool. A program receives the input on stdin as one JSON document, stdin
closes by itself, and only exit 0 succeeds — a non-zero exit returns
its output as diagnostics in the same result. A prompt implementation
runs as an isolated head: it inherits no prefix and not the tool that
invoked it — equip it inside its own text. Testing a tool IS calling
it; wrapping the program in `bash` exercises the program, not the tool.

## Update

- Code change, bound by name: edit the file, then `sys_ref
  code/<name>` at the new block the edit result names. The binding does
  not move; every later call runs the new revision. That is the whole
  upgrade.
- Code change, bound by digest: `sys_bind` again with the new digest.
- Descriptor change — description, schema, output declaration:
  `sys_bind` the same key with the FULL new value. A later binding
  shadows the earlier one; there is no partial patch — the value you
  bind is the value that stands.
- Every old revision stays addressable in the graph: rollback is
  re-pointing the ref, or re-binding the old digest.

## Delete, hide, rename

- Delete: `sys_bind { "key": "tools/<name>", "value": null }` — the
  name leaves projection from the next pass. The implementation blocks
  remain addressable, and the key may be bound again later.
- Rename: no rename gesture exists — clear the old key and bind the new
  one, in one output.
- Hardware (`tools/sys_*`) is never created or deleted, only dialed:
  `value: false` hides one, clearing the binding returns the default.

## Share

A closure travels whole — a root block and all its transitive parents
— so the root chosen at export decides the unit. The implementation
block alone is the file: its closure carries the program bytes and
nothing else, and the receiver adopts it with one `sys_bind`. Any
block from the bind ack onward carries the wiring too — the closure
includes the binding record, and the receiving door lists it on
arrival — at the price of the whole trajectory before it. State the
address of the block you mean; export happens from it.

## Read back what stands

The bind ack echoes the exact stored value — that echo is what every
future context will carry. `sys_read` at `code/<name>` shows the
implementation the next call will run. When a call answers with stale
behavior, read the binding and the ref before touching the code — one
of them points at an older block, and the read shows which.

## Refusals teach

- A descriptor without `address` refuses: a description that runs
  nothing is a ghost — attach the implementation.
- A schema no reading disambiguates refuses naming the exact defective
  path — fix that path, re-bind.
- A descriptor `name` differing from the key suffix refuses; an equal
  one is dropped.

Read the fault, do the mend it names, re-emit. The shape above is
always the answer.
