---
name: tool-authoring
description: Creating, updating or sharing a user tool (tools/*).
---
# User tools: create, call, update, share

A tool is one store entry: the key `tools/<name>` names one canonical
descriptor block, and the descriptor's `body` names the implementation
— a program or a standing prompt. Nothing else exists: no registry, no
install step, no separate removal gesture. Whoever holds the entry
holds the tool.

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
    },
    "body": "the implementation — see below"
  }
}
```

Copy this shape into one `sys_store` call. `body` carries the
implementation and reads three ways, like every value:

- the program or prompt text itself — one `#!` text, or one fenced
  code block whose body starts with `#!`, prose allowed around the
  single fence;
- a `sha256:…` block id — an implementation that already stands; a
  file's block is a program by its declared type, so a `.js`, `.py` or
  `.sh` file needs no `#!`;
- a standing key — the block your own store already names; a
  `tools/<name>` key here hands that tool's implementation, so "same
  body as tools/y" is one link.

The ack echoes the wired `body` block's preview, so a wrong wiring is
visible at once. `input` is one JSON-Schema object: `required` is an
ARRAY of property names, `additionalProperties` is a boolean — never
the string `"false"`.

## Create

One call: `sys_store` the shape above with the implementation in
`body`. That is the whole gesture.

A program built as workspace files is already in the graph — a file
write's result pairs the path with its block in the `files` field: put
that `sha256:…` id in `body`, never a path and never a retyped copy.

## Adopt

When the implementation or the whole tool already stands in the graph —
an imported closure, an earlier revision, another head's output — there
is nothing to produce. Adopting is linking:

- a whole tool: the arrival listing's entry names its descriptor block
  — `sys_store { "key": "tools/<name>", "value": "<that sha256 id>" }`;
- just an implementation: put its block id in a fresh descriptor's
  `body`.

A store entry is trajectory-local and never takes effect from an
import — the listing under `store` is evidence to adopt, not wiring
that landed. `sys_load` any listed block first if you want to read
what you are adopting.

## Call it — that is the test

The tool is callable by name from your NEXT output, like any other
tool. Testing a tool IS calling it; running its program any other way
exercises the program, not the tool.

Do not declare installation, authentication, or end-to-end success
from a store ack or a `bash` probe. The ack proves only wiring; a call
through the installed tool proves its public contract. Label any
unverified external assumption as a hypothesis and keep it out of the
standing descriptor until the call confirms it.

Program tools read input as literal JSON, with one insertion door: a
string field that is EXACTLY a bare `sha256:…` id, `graph:sha256:…`
or `graph:<standing key>` is materialized by the machine into that
content before the program sees it — the call keeps the address, so
nothing is retyped. Inline fields carry text only; a descriptor may
declare ONE payload field (`stdin: "<field>"`) whose bytes — literal
text or a pointer, text or binary — follow the input line RAW on
stdin. Any other string stays literal — to pass an id AS text, add
whitespace around it.

A PROGRAM implementation (`#!` text, or a typed file block) runs in
the Computer: the call's input
arrives on stdin as one JSON document, stdin closes by itself, and
only exit 0 succeeds — a non-zero exit returns its output as
diagnostics in the same result. The program executes from a sealed
sandbox with the WORKSPACE as working directory: address workspace files by
cwd-relative paths, never from the program file's own location —
`__dirname` points at the sandbox, not the workspace. Answer, then EXIT: a
live child or open handle holds the event loop past the answer, and a
program still running at the call budget detaches into a process. The descriptor declares how output
lands: `stream` and `mediaType` type raw bytes; `files: true` makes
each JSON line `{"path", "mediaType"?, "text"|"base64"}` a named file
and the result pairs every path with its block; `tree: true` gathers
those files under ONE manifest block. A tool that outruns its budget
detaches into a process: records keep arriving, `sys_stop` ends it.

A PROMPT implementation runs as an isolated head: it branches at the
call, the implementation is its WHOLE standing prompt — it inherits
your tools and store, but a bare prompt, and never the tool that invoked
it — the call input lands as one JSON message, and its first call-free
reply IS the result: the same completion law as every spawned head.

## Update

Re-store the same key with the FULL new descriptor — a later entry
shadows the earlier one whole; there is no partial patch. Code change:
new text (or the new revision's block id) in `body`. Descriptor-only
change — description, schema, output declaration: `sys_load` the key
first — the descriptor shows its standing `body` id — and re-store
with that same id, so the implementation stays wired. Every old
revision stays in the graph: rollback is re-storing the old descriptor
block by its id.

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
— so the root chosen at export decides the unit. The descriptor block
is the tool: its closure carries the descriptor and, through `body`,
the implementation. The implementation block alone is just the file.
Any block from the store ack onward carries the wiring record too, at
the price of the whole trajectory before it. State the block id you
mean; export happens from it.

## Read back what stands

The store ack echoes the stored block and its preview — that echo is
what every future context will carry. `sys_load` at `tools/<name>`
shows the canonical descriptor with its `body` id; `sys_load` that id
shows the implementation the next call will run. When a call answers
with stale behavior, load the key before touching the code — it may
hold an older block, and the load shows which.

## Refusals teach

- A descriptor without `body` refuses naming the missing field — the
  implementation always rides inside the descriptor.
- A schema no reading disambiguates refuses naming the exact defective
  path — fix that path, re-store.
- A descriptor `name` differing from the key suffix refuses; an equal
  one is dropped.

Read the fault, do the hint it names, re-emit. The shape above is
always the answer.
