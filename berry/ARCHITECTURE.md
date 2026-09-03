# Berry architecture

This file is the implementation contract. The core is rebuilt from these laws,
not from former APIs or their names.

## 1. Machine boundary

Berry has three phases:

```text
source --compile--> object --link--> Bundle
Bundle --import--> Memory + root
Memory + root + Model + World --boot--> computation
```

Compilation and linking happen before execution. The Processor never reads a
source tree, resolves a source symbol, parses a path, discovers an entry file,
or applies a source convention. The same Bundle is independent of the Model
that later executes it.

`seed/`, file names, directories, frontmatter, manifests, namespaces, tool
declarations, and entry-file conventions are possible source-language layers.
None of them is a Memory or Processor concept.

## 2. Address

An `Address` is exactly 32 bytes:

```text
Address = SHA-256(canonical Block bytes)
```

Its external spelling is exactly 64 lowercase hexadecimal digits. The text is
boundary notation, not a second address form. Addresses are compared by their
32 unsigned bytes.

## 3. Block

A Block is the sole unit written to Memory:

```text
Block = Data × finite-set(Address)
```

`Data` is an uninterpreted finite byte string. `edges` is a mathematical set:
it has no names, order, roles, or repeated members. Any such meaning belongs in
`Data` and may refer to an edge by its index in the canonical serialization.

The one canonical Block encoding is:

```text
u32be edge-count
edge addresses sorted by their 32-byte value
data bytes
```

Sorting is only the unique byte representation of a set. It does not give the
edges semantic order. A decoder rejects duplicates and any other order.

A Block is immutable. Its address is derived from its complete canonical
encoding and reverified on every read.

## 4. Memory and graph

Memory is a verified partial function:

```text
Memory : Address ⇀ Block
```

Its complete primitive interface is:

```text
append(data, edges) -> Address
get(address) -> Block | absent
```

Before a Block may stand, every member of its edge set must already stand.
Therefore the standing relation is a DAG by construction. Repeating an append
of the same value is idempotent. Memory never interprets `Data`, enumerates its
storage, resolves a name, or performs execution.

Physical persistence is the two-operation `Storage` port `read/write`. Memory
does not choose or construct a storage adapter.

Graph operations are derived solely from `get` and Block edges. The current
primitive derived operation is:

```text
closure(roots) = the finite down-set reachable through edges
```

The returned parent-before-child array is a deterministic traversal used for
exchange. The graph value itself is a set; traversal order adds no graph
semantics.

## 5. Bundle

A closure is a mathematical graph value. A `Bundle` is the canonical byte
form of one rooted closure. It is transport, not runtime state and not a
Block.

```text
Bundle = encode(root, closure(root))
```

The Bundle contains the root address followed by every closure Block exactly
once in parent-before-child order. Decode verifies every Block hash, standing
order, uniqueness, the final root, full reachability from that root, and the
absence of trailing bytes. Blocks outside the root closure are invalid.

`Bundle.export(memory, root)` produces bytes. `bundle.import(memory)` appends
the verified Blocks and returns `root`. Once imported, the Processor receives
only that address. There is no runtime `Image` object or image registry.

## 6. Compiler and linker

Source symbols exist only before runtime. The compiler turns source text and
symbolic references into object bytes and relocations. The linker resolves
each relocation to an Address, writes referenced Blocks before referrers, and
erases all symbols. A symbolic reference cycle is rejected because a direct
content-addressed cycle has no finite construction under the standing-parent
law.

The linker emits a Bundle rooted at the linked entry symbol. The name of that
symbol is absent from the Bundle. A source frontend may later derive these
symbols from files or any other notation, but that frontend is outside this
contract.

## 7. Processor code

Memory does not know executable Blocks. The Processor recognizes one code
encoding in Block data. Code is a finite sequence of:

```text
text(bytes)
reference(edge-index)
```

Sequence and repetition live in these data bytes. `edge-index` selects a
member from the Block's canonically serialized edge set. Every edge of a code
Block must be selected at least once; an unused edge makes the code
non-canonical. Rendering concatenates text with the full hexadecimal spelling
of each selected Address.

This code is model-neutral. A particular Model is an execution unit attached
when the Processor runs; model identity is not embedded in the program or the
boot record.

## 8. Execution record

Processor state is itself appended as ordinary Blocks. Their data uses the
Processor event codec; their address dependencies use the same unnamed Block
edge set as every other value. Event fields that distinguish `lead`, `system`,
`request`, and other operands contain indices into that set. Those roles are
Processor semantics in data, never edge kinds in Memory.

The event algebra is:

```text
origin
boot(lead, system, argument?)
frame(lead, request, slot, system, base, argument?)
receipt(lead, frame)
input(lead, content)
output(lead, status, items)
result(lead, request?, slot?, content)
```

There is no mutable event. A later fact is another Block whose `lead` names
the earlier head. Several new leads from one head form a cactus stack over the
DAG.

Only the selected `head` is mutable outside Memory. All registers are a pure
fold of its primary lead line:

```text
Registers = { head, base, tag, frame? }
```

- `head` is the selected newest event.
- `base` is the exclusive lower bound of the projected message line.
- `tag` is the boot event of the computation.
- `frame`, when present, is its most recent closed-call frame.
- `system` is derived from `frame.system`, otherwise `tag.system`; it is not a
  separately stored register.

Boot appends `origin` and then `boot(system=root)`. The boot address becomes
`head`, `base`, and `tag`, so the initial message window is empty. The Model is
a Processor dependency and can be replaced without changing the imported
Bundle.

## 9. Projection and addressability

Before a Model step, the Processor deterministically compiles the selected
line into a context:

```text
system   = rendered code at the derived system address
argument = the boot or frame argument, when present
messages = events after base through head
tools    = load, store, call, plus explicitly supplied World operations
```

The projection is not Memory and creates no Blocks. Recompiling the same head
with the same World declarations yields the same context.

An Address is accepted from a Model only when its exact 64-hex spelling was
made visible in that context. There are no relative names, paths, aliases, or
implicit namespace lookup. A Block load renders its data and complete edge
set; those addresses become available for later instructions. The projection
does not recursively expand a closure.

## 10. Instructions

The closed Processor instruction set is:

```text
load(from)
store(value, edges)
call(system, base, argument?)
```

`load` observes exactly one visible Block. `store` appends one value with an
explicit finite set of visible edges. `call` accepts the direct Address of an
executable Block. Its base operand is `head`, `base`, or a visible Address on
the current primary line. No instruction accepts a path.

World operations are not Processor instructions. They are an explicitly
provided open alphabet. A Processor step records their requests and returns
them to the owner of scheduling and effects; only a delivered result is
appended to the line.

## 11. Closed call

Every `call` follows one mechanism:

1. The Model output records the request on the caller line.
2. The Processor appends a frame whose lead is the caller head before that
   output, whose request and slot identify the call, and whose system is the
   direct target Address.
3. A non-message receipt referring to the frame advances the caller line and
   makes the child reachable from its head.
4. The frame Address is the initial child head. Folding it selects the child
   system and base while inheriting the boot tag.
5. The scheduler may advance caller and child independently.
6. A terminal child head returns as a result matching the original request
   and slot, appended to the caller's current head.

Frame folding revalidates the recorded request, slot, target, base, and
argument. Syntax alone cannot open a frame.

## 12. Ownership

Memory owns immutable values and hash verification. Processor owns event
meaning, register derivation, projection, and deterministic transitions.
Model supplies proposed output. World supplies external facts. A future
Machine may own heads, scheduling, cancellation, Bundle import, and World
delivery, but may not move compilation, linking, name resolution, or source
conventions into the Processor.

There are intentionally no compatibility aliases. New structure is admitted
only when it cannot be expressed as a finite composition of these laws.
