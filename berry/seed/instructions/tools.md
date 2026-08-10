# User tools: create, update, delete

A tool is one store entry plus one implementation. The key
`tools/<name>` carries the caller-facing descriptor; the implementation
— a program or a standing prompt — is the block in focus when you
store: the message you just wrote, or the block you last `sys_load`ed.
Nothing else exists: no registry, no install step, no separate removal
gesture. Whoever holds the entry holds the tool.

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
  }
}
```

Copy this shape into one `sys_store` call. The implementation is the
FOCUS — the message you just wrote, or the block you last loaded —
and the ack echoes the bound target's nature, so a wrong wiring is
visible at once. `input` is one JSON-Schema object: `required` is an
ARRAY of property names, `additionalProperties` is a boolean — never
the string `"false"`. The value may also declare how a program's
output lands: `stream` + `mediaType` for raw bytes, `files: true` for
file units, `tree: true` for one manifest — the machine instruction
has the details.

## Create

For an implementation that already stands in the graph, skip to Adopt.

Write the implementation — one `#!` program or one standing prompt —
as your message, and `sys_store` the descriptor above in the same
output. That is the whole gesture: one message, one call.

A program built as workspace files with `write_file` is already in the
graph — the result's `files` field names its block: `sys_load` that
block id, then `sys_store` — the load puts it in focus.

## Adopt

When the implementation already stands in the graph — an imported
closure, an earlier revision, another head's output — there is nothing
to produce. Never retype what stands: a byte-identical copy collapses
into the same block and buys nothing, and a near-copy drifts. Adopting
is reading:

`sys_load` the existing block, then `sys_store` the shape above — the
same output is fine; the load puts the block in focus and the store
wires it.

A closure arrival lists the store records it brought under
`bindings`. A store entry is trajectory-local and never takes effect from
an import: `sys_load` the record for the descriptor, and take the
implementation from the entry's `target` — it names the block the
source wiring actually ran; `sys_load` that target, then store.

## Call it — that is the test

The tool is callable by name from your NEXT output, like any other
tool. A program receives the input on stdin as one JSON document, stdin
closes by itself, and only exit 0 succeeds — a non-zero exit returns
its output as diagnostics in the same result. A prompt implementation
runs as an isolated head: it inherits no prefix and not the tool that
invoked it — equip it inside its own text. Testing a tool IS calling
it; wrapping the program in `bash` exercises the program, not the tool.

## Update

Code change: write (or load) the new revision, `sys_store` the same
key — the authored implementation rewires it. Descriptor-only change —
description, schema, output declaration: just re-store the key with
the FULL new value; the standing implementation stays wired (your
prose never becomes the implementation). A later entry shadows the
earlier one whole; there is no partial patch. Every old revision stays
in the graph: rollback is loading the old block and re-storing it.

## Delete, hide, rename

- Delete: `sys_store { "key": "tools/<name>", "value": null }` — the
  name leaves projection from the next pass. The implementation blocks
  remain in the graph, and the key may be stored again later.
- Rename: no rename gesture exists — clear the old key and store the
  new one, in one output.
- Hardware (`tools/sys_*`) is never created or deleted, only dialed:
  `value: false` hides one, clearing the key returns the default.

## Share

A closure travels whole — a root block and all its transitive parents
— so the root chosen at export decides the unit. The implementation
block alone is the file: its closure carries the program bytes and
nothing else, and the receiver adopts it with one load and one store.
Any block from the store ack onward carries the wiring too — the
closure includes the store record, and the receiving door lists it on
arrival — at the price of the whole trajectory before it. State the
address of the block you mean; export happens from it.

## Read back what stands

The store ack echoes the exact stored value — that echo is what every
future context will carry. `sys_load` at `tools/<name>` shows the
implementation the next call will run. When a call answers with stale
behavior, load the key before touching the code — it may hold an older
block, and the load shows which.

## Refusals teach

- A descriptor stored with nothing in focus refuses (`focus_empty`):
  a systool acts on the block you last wrote or read, and there is
  none yet — write the implementation, or `sys_load` it, then re-store.
- A schema no reading disambiguates refuses naming the exact defective
  path — fix that path, re-store.
- A descriptor `name` differing from the key suffix refuses; an equal
  one is dropped.

Read the fault, do the mend it names, re-emit. The shape above is
always the answer.
