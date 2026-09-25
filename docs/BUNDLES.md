# Bundles: graph closure, exchange, and loading

Date: 2026-09-26.
Status: immutable graph memory, common v1 bundle encoding, history restoration,
and assembly build/load are implemented. Source linking, dynamic installation,
and activation remain subsequent work, explicitly separated below.

The [product frame](../PRODUCT_FRAME.md) owns the user experience.
[Resources](RESOURCES.md) owns the resource and lifecycle requirements beneath
agents. This document owns the common bundle concept and its use for composition
build, source linking, startup, installation, and activation. [History](HISTORY.md)
owns the meaning of history and state exports. [Assembly](ASSEMBLY.md) remains
the startup contract. YAML is its authoring format; the built root is its
portable representation.

## Composition, closure, and bytes

The user's formulation is the design basis: a bundle is the byte representation
of a selected finite graph closure. A composition, library, data collection, or
history at a selected point can supply that graph. Use one serialization and
integrity mechanism; the root's contract determines how to interpret the content.
The concrete encoding and root contracts are specified below.

For compositions, this is the common unit for building, exchanging, and loading
agents or libraries between compatible machines. Startup selects a main entry
from such a bundle; a library need not start work when loaded. A history bundle
can use the same mechanism without acquiring callable behavior.

Keep three concepts distinct:

| Concept | Meaning |
| --- | --- |
| Selected graph | Content and explicit relationships, such as composition dependencies or a recorded history prefix. |
| Closure | The content reachable from the selected root under the declared reference relation. |
| Bundle | A validated serialization of that root and its closure; interpretation follows the root's contract. |

For a finite graph `G = (V, E)`, select a root `r`. Define `C` as the least set
containing `r` and the targets of every edge in `E` whose source is in `C`.
The logical payload is:

```text
bundle = serialize(r, C)
```

The selected root can describe several entries or exports and their external
requirements. For a composition, `E` follows packaged dependencies, including
deferred discovery references. For history, it follows the selected history
boundary and required values. Define these relationships explicitly; do not
implicitly traverse every causal or textual reference or treat reachability as
permission. External requirements terminate at declared capability contracts;
the receiving machine provides and authorizes their implementations. A bundle
is closed over its selected content and explicit about its environmental
requirements, rather than containing every resource in the world.

For comparison, Nix defines closure through paths that are "directly or
indirectly" reachable and distinguishes build-time from runtime dependencies
([primary source](https://nix.dev/manual/nix/2.28/glossary.html#gloss-closure),
checked 2026-09-26). This supports the dependency-closure interpretation; it
does not prescribe Nix's format, language, or store for Berry. A reusable build
recipe, its built result, and a running execution still have different contents.

A graph closure is meaningful only after selecting its edges and boundary.
Declarations and source resolution must establish those dependencies; do not
promise to infer all dynamic dependencies by inspecting arbitrary executable
code. Runtime discovery is an explicit capability under grants, not an ambient
dependency on the author's machine.

The format needs deterministic content identity and validation of dependency
completeness. A received payload must be checked before it becomes available;
truncation, inconsistent references, or unresolved requirements must not publish
a partially usable installation. Content identity proves which bytes were
received, not their safety, permissions, or behavioral suitability.

Recursive calls do not require recursive hash definitions. Internal identifiers
and a hash of a whole canonical composition can represent mutually referring
routines; the [current native snapshot](../routines/compose.ts) already uses
internal names within one composition identity. Do not force the runtime call
graph to be acyclic merely to copy a content-addressed storage layout. The final
encoding uses explicit content references and canonical JSON framing below.

## Implemented memory and bundle contract

[Memory](../machine/history/memory.ts) owns immutable JSON values indexed by
the existing [value address](../machine/history/value.ts): SHA-256 of canonical
UTF-8 JSON. It does not own execution, authority, or a second persistent journal.
History uses this same memory as its rebuildable value index; a standalone builder
uses a separate instance for the content being built.

A content edge is exactly a singleton object `{"$ref":"sha256:<64 lowercase hex digits>"}`.
`reference(address)` constructs it. Address-looking strings are ordinary data.
Other objects, including schema references such as `{"$ref":"#/$defs/Item"}`,
do not become content edges. The singleton form is reserved even inside otherwise
opaque JSON; represent a literal example as text. No URI fetch or ambient file
read occurs while following an edge.

The spelling uses the established reference vocabulary. JSON Schema describes
`$ref` as a "URI-reference"
([primary source](https://json-schema.org/understanding-json-schema/structuring#ref),
checked 2026-09-26); MCP identifies resources by "URI"
([primary source](https://modelcontextprotocol.io/specification/2025-11-25/server/resources),
checked 2026-09-26). Berry's exact singleton and hash semantics are its own
storage contract, not JSON Schema resolution or an MCP resource endpoint.
Memory, closure, and bundle retain the user's chosen meanings.

`Memory.prepare(values)` copies and validates a whole batch without publishing
it. Every content reference must resolve within that batch or existing memory.
The owner publishes only after its acceptance boundary succeeds. `put(value)`
prepares and publishes one value for standalone construction. Equal values
deduplicate. Closure traversal is iterative, visits each dependency once, sorts
outgoing addresses, and emits dependencies before their referring value.

[Bundle encoding](../machine/history/bundle.ts) is UTF-8 canonical JSON with
exactly three fields: `{"root": address, "values": [...], "version": 1}`.
The values array is exactly that traversal from the root, with the root last.
Each value retains the normal 128-level depth allowance independently of the
transport envelope. There is one serialization for data, assemblies, and history.

Import creates isolated memory and checks canonical bytes, version, addresses,
reference closure, duplicates, ordering, and absence of unrelated values before
returning it. Default limits are 64 MiB and 100,000 values; low-level callers may
provide explicit positive limits. A changed leaf with unchanged referring hashes
fails admission. Self-consistently rewritten content has a different root:
hashing establishes content identity, not author authentication.

### Assembly root and startup

`buildAssembly(path)` reads the assembly YAML, selected catalog descriptors,
and native sources without credentials or provider calls. It creates an
`assembly-v1` root containing `entry`, optional `startup: true`, `permissions`,
`limits`, installed `components` IDs, optional `models` reference, and `routines`
references. Each native definition is validated and addressed; source paths are
absent. Catalog preference is retained within the declared connection selection.
All explicitly listed routines are included, sorted by name; dependency pruning
and library exports are later source-composition work.

`loadBundle(bytes, installed, keys, send)` checks that root, reads its definitions,
connects selected models with receiver credentials, resolves installed components,
and validates native dependencies, grants, callable contracts and entry. Loading
does not invoke the entry. Code implementations remain installed host dependencies;
the bundle contains their required IDs, not executable JavaScript or a sandbox.
The receiving bindings supply versions, schemas and ports, which accepted calls
then pin. A component ID alone does not promise portable code behavior.

`loadAssembly(path, ...)` is only build followed by this loader. CLI, server, and
desktop source startup therefore use the same bundle admission path. The CLI and
server can also load already built bytes. Entry selection has one owner: the
assembly root. Source YAML is not a competing runtime declaration. Native
composition identity remains `routine-v1`.

### History root and restoration

`Machine.export()` selects the latest committed history boundary. Commit
`previous` and `values` are explicit content references, so the common traversal
includes the retained journal prefix and its owned values. New commits cannot
change an already exported bundle. [History](HISTORY.md#7-implemented-initial-format)
specifies the physical journal envelope and atomic restoration.

Restoration preserves the original machine, execution and call identities into
empty storage. It does not create an independent clone, dispatch work, copy
credentials, or transfer external sessions. The host must stop the former owner
before running the restored machine. Resume still requires compatible bindings,
original limits, and ordinary uncertain-effect recovery. This is history
restoration, not a snapshot of arbitrary host resources.

Tests in [bundle storage](../machine/history/bundle.test.ts) and
[bundle journeys](../tests/bundles.test.ts) cover shared graph dependencies,
corrupt and incomplete payloads, bounded admission, restoration rollback, two
different startup entries, native model execution after source deletion, and
CLI build/run/export/restore. Model transport is controlled in these tests.
An independent mutation removed the exact-closure size check in an isolated copy;
the corrupt-payload witness then failed on accepting an unreachable extra value.

## Exchange and startup boundaries

The same composition bundle can be loaded into two machines, producing distinct installed
capabilities and executions with each machine's own resources, grants, and data.
Content identity must not merge those identities. The receiver validates
supported execution contracts, code/runtime requirements, model capabilities,
and requested resource access before dispatch. Importing bytes is not execution
permission, and matching schemas alone does not prove model quality.

For a tracker, a composition bundle can contain its interface, routines, schemas,
and initial templates. The receiver supplies permitted storage and model connections.
The person's accumulated food records and credentials are not implicitly shared.
Use a separate explicit data-export scope when sharing records is intended.

The same serialization mechanism can carry a startup composition, a history
prefix, selected data, or an explicitly scoped machine snapshot. The payload's
contract determines whether loading makes behavior available, exposes data, or
restores state. Byte import alone does not dispatch an entry or repeat effects.

Loading startup behavior and restoring a running machine are different
operations over that common mechanism. Transfer of live state needs rules for
machine identity, history, outstanding calls, external connections, and owned data, as framed in
[machine portability](IMPLEMENTATION_REFERENCE.md#placement-portability-and-connected-machines).
The shared bundle encoding does not itself promise resumption of an arbitrary
live process or external agent session. It also does not turn a growing journal
into one forever-unchanged bundle: each selected history boundary fixes content
for that export.

Legacy already uses [one bundle encoder](../berry/memory/bundle.ts) for compiled
content and [machine export](../berry/machine.ts). The latter exports from the
current `head`. In the new [History](../machine/history/history.ts), commits link
backward through `previous`; a complete retained prefix is selected by its latest
included commit, not by the origin alone. A local in-memory audit on 2026-09-26
confirmed backward traversal and a legacy bundle roundtrip from the latest of
three linked blocks. This verifies the reference direction and shared legacy
mechanism. The new implementation now uses its own common encoder and explicit
references, with the witnesses listed above.

## One build mechanism

The initial bundle is built before the machine loads its entry. It supplies the
main assistant and the selected agents and libraries, including development or
reflection capabilities when configured. Their instructions and behavior belong
in the bundle. The machine understands resource and execution contracts and a
declared entry; it does not need a list of agent roles in Control.

The user's boot-image analogy describes this built starting content. Berry calls
it a startup bundle. It is separate from the machine's identity, accumulated
history, user data, credentials, and physical host configuration. Rebuilding or
replacing it does not recreate the person's machine or erase their work.

Startup and development inside Berry must use the same source compilation and
dependency rules. The first build is performed by host tooling; an installed
development agent can invoke the same capability through granted tools later.
The machine does not need an already running development agent to start.

The complete source-composition target, extending the implemented path, is:

```text
source and selected dependencies
    -> validate definitions, resolve references, expand included instructions
    -> build a bundle with explicit entries and resource requirements
    -> bind permitted host resources and validate installation
    -> select the declared startup entry or invoke an installed entry
    -> ordinary execution through Control
```

An agent bundle can include routines, supporting code, libraries, interface
assets, and evaluations. A library can expose reusable capabilities without a
startup action. A startup bundle must identify the main entry unambiguously.
Entry selection has one owner in the current assembly root. General library
exports and installation metadata still need their contracts.

Machine assembly provides the selected resources and permission ceiling. A
bundle declares requirements; installation checks and binds them. A declaration
cannot supply an absent executor or grant itself access. Model requirements
resolve through the shared catalog; execution records the effective selection.
Portable source and host-specific resolved bindings have different purposes.

## Source composition requirements

Keep source paths and definition identity long enough to resolve dependencies
and diagnose errors. Libraries need scoped definitions and explicit exports so
that unrelated libraries can use the same local name. Ambiguous imports or
callable names must fail deterministically, independently of traversal order.

Support two distinct authoring operations:

- Include reusable instructions at build time. Inclusion copies the selected
  instruction content; it does not implicitly inherit a model, tools, or grants.
- Refer to a capability for discovery and later activation or invocation.
  Render its description and resolved reference from its definition, and retain
  the dependency required to make that reference usable.

Metadata has one source. A discovery listing, rendered instruction reference,
and callable description derive from the same definition. Names, display
metadata, content identity, and access permission have distinct meanings. A
printed address does not grant authority. Source resolution must diagnose
missing references and inclusion cycles before work starts. Code examples need
an explicit literal boundary so their illustrative references remain text.

Instruction-only guidance should be reusable without requiring an inference
just to load it. Decide its source representation alongside native definitions;
do not invent an executable language in YAML. Real code expresses exact control
flow, and instructions express model-directed behavior.

Select the content required by declared entries and explicit library exports,
including capabilities available for later discovery. Excluding unrelated source
must not accidentally discard those deferred dependencies. Pin the resulting
composition and accepted call targets. Preserve supported recursive routine
calls; an inclusion cycle and a runtime call cycle are different problems.

The source linking notation remains open. The legacy spelling below
is evidence, not an implemented extension to the current parser. Keep development
markers at v1, including `routine-v1`; this work does not authorize version bumps.

## Installation, activation, and invocation

Installation makes a built capability available under the machine's resource
and permission rules. Activation selects its instructions and permitted
interface for current work. Invocation starts a particular operation through
the callable boundary. These are separate transitions with explicit owners.

The Agent Skills specification names "Progressive disclosure" and separates
"Metadata", "Instructions", and "Resources"
([primary source](https://agentskills.io/specification#progressive-disclosure),
checked 2026-09-26). Use this as the discovery reference; mapping it to Berry's
native routines and permissions still requires a concrete contract.

Activation must record the selected content and dependencies needed to establish
what informed subsequent decisions. It must not rewrite accepted calls or
expand the current grant. Specify how activation survives context reduction,
restart, and explicit deactivation. An ordinary file read must not silently
install executable code. Calls to activated capabilities still use Control's
single scheduling and concurrency boundary, including complete parallel batches.

An update makes a new built composition available for subsequent work. Define
how it affects existing installations, retained data, active executions, and
host resources before enabling updates. Accepted calls keep their recorded
targets. Existing assembly compatibility checks are not a general live-update
mechanism, and development iterations do not authorize rewriting user history.

## Legacy evidence and the current gap

The source paths in this section were inspected on 2026-09-26. The protected
legacy remains a read-only reference, not an implementation dependency.

| Boundary | Legacy evidence | Current native path |
| --- | --- | --- |
| Source library | [Source reader](../berry/composition/source.ts) recursively collects definitions with container paths; a file may hold several definitions. | [Loader](../composition/load.ts) reads one file or a shallow directory into strings; [parser](../routines/parse.ts) reads one definition followed by literal instructions. |
| Inline instructions | [Compiler](../berry/compiler/compile.ts) expands a standalone `{{selector}}`, resolves included references relative to their source, and preserves fenced examples. | The instruction body is passed unchanged into [Routine](../routines/routine.ts) and its prepared model input. |
| Rendered reference | The compiler turns `[[selector]]` into `name`, `description`, and the compiled descriptor address; it also retains a graph dependency. | [Composer](../routines/compose.ts) resolves declared tools and summary dependencies, not textual references. |
| Bundle | [Seed build](../berry/composition/seed.ts) selects a root closure, compiles, links, and exports it through [bundle storage](../berry/memory/bundle.ts). | [Assembly build/load](../composition/assembly.ts) packages definitions through the common closure encoder. Native composition then pins effective model settings and resolved tools. Dynamic installation is subsequent work. |
| Activation | [Descriptor loading](../berry/processor/compile.ts) presents instructions and adds the descriptor's direct callable interface while its read receipt remains in context. | Routine instructions and offered tools are fixed at construction. Reading Markdown does not change that interface. |
| Creation during execution | [Build](../berry/composition/build.ts) compiles visible source into an immediately callable descriptor. | An equivalent installation path was not found in the inspected [components](../composition/components.ts), [assembly loader](../composition/assembly.ts), or [Machine API](../machine/machine.ts). |

In the legacy rendered reference, the metadata fields are `name` and
`description`; there is no separate `title` field in that
[source definition](../berry/compiler/source-format.ts). The address names the
compiled descriptor, not just its instruction text. Inline inclusion does not
by itself export the included descriptor's tools.

Legacy startup compiles `chat` and separately loads task, reflection, and other
selected roots in [runtime composition](../berry/composition/runtime.ts). It is
evidence for reusable compilation, not a requirement to reproduce its hardcoded
role mapping. Its address graph, authority rules, and executable frontmatter
are not the new machine's contract.

The audit ran [build tests](../berry/tests/build.test.ts) and
[descriptor-load tests](../berry/tests/descriptor-load.test.ts): 13 passed with
controlled models. They cover source resolution, reproducibility, creation and
immediate invocation, and activation lifetime. A separate comparison of legacy
compilation and current model-input preparation confirmed literal markers in
the current path, acceptance of a textual missing reference as literal text,
and changed composition identity after adding an unrelated routine. These
checks made no provider requests and do not establish task quality.

## Ownership and remaining decisions

| Responsibility | Boundary |
| --- | --- |
| Immutable content, references, closure and byte framing | `machine/history/memory.ts`, `value.ts`, and `bundle.ts`; History adds journal semantics. |
| Native source parsing, linking, metadata rendering, composition snapshots, and activation behavior | `routines/`, using public machine contracts. |
| Physical source access, code execution, serving assets, and isolation | Adapters implementing declared resource contracts. |
| Host construction, startup resource selection, and cleanup wiring | `composition/`; declarations remain data. |
| Agent discovery and development instructions, semantic trigger policy | Installed agents and libraries. |
| Accepted installation state and resource lifetime | Explicit machine-facing ownership to be specified with [Resources](RESOURCES.md); not an ad hoc registry in a prompt or client. |
| Invocation scheduling, accepted state, grants, limits, and recovery | Existing Control and History boundaries. |

The lower foundation is memory, closure, bundle admission, and loading. Process
and hosting work is deferred by the user's 2026-09-26 correction. Next settle
source scopes and exports, linking and inline metadata, installation state,
code isolation, activation retention, and update behavior before implementing
those higher layers.
Give each fact one owner; do not implement a second scheduler or execution store.

Acceptance must include two different startup bundles on the same machine
implementation, source errors rejected before execution, deterministic metadata
rendering, shared library use, and deferred activation within grants. Complete
one in-machine creation journey with build, test, installation, invocation,
reopening, and another iteration. Show that ordinary UI use and idle availability
do not create inference requests, that changed content does not retarget pending
calls, and that an unavailable host dependency is reported explicitly.
