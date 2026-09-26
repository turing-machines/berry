# Bundles: graph closure, exchange, and loading

Date: 2026-09-26.
Status: graph memory, common v1 encoding, source compilation/linking, history
restoration, assembly build/load, and durable native installation are implemented.
Addressed content reads and native interface presentation are implemented through
[Content](CONTENT.md), without a separate skill activation contract.

The [product frame](../PRODUCT_FRAME.md) owns the user experience.
[Resources](RESOURCES.md) owns the resource and lifecycle requirements beneath
agents. This document owns the common bundle concept and its use for composition
build, source linking, startup, installation, and activation. [History](HISTORY.md)
owns the meaning of history and state exports. [Assembly](ASSEMBLY.md) remains
the startup contract. YAML is its authoring format; the built root is its
portable representation.

[Terminology and storage layers](TERMINOLOGY.md) compares package, plugin,
library and bundle with current agent ecosystems and classical platforms. It
locates graph memory above host persistence and below root interpretation;
distribution names remain recommendations rather than extra runtime containers.
[Long-term foundation](FOUNDATION_REVIEW.md) evaluates the code and industry
evidence behind these boundaries. [Development](DEVELOPMENT.md) specifies the
implemented build/install/start journey and its current limits.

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

[Memory](../machine/memory/memory.ts) owns immutable JSON values indexed by
the existing [value address](../machine/memory/value.ts): SHA-256 of canonical
UTF-8 JSON. It does not own execution, authority, or a second persistent journal.
History shares its value preparation and closure laws, retaining a rebuildable
metadata index and reading payloads on demand. A standalone builder uses Memory
for the scoped content being built.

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
`closure(root, limit)` returns an iterator; its value bound applies during
traversal, including a deep chain before its first dependency can be emitted.
Prepared batches expose their validated immutable values so the journal can
persist and publish those same snapshots. Sharing never trusts caller-supplied
shallow freezing.

Standalone Memory and durable History use the same preparation and traversal
procedures. History traverses indexed edges and reads payloads asynchronously on
demand; standalone Memory holds a build's scoped values directly. Both feed the
same `BundleEncoder`, so storage access does not introduce a second wire format.

[Bundle encoding](../machine/memory/bundle.ts) is UTF-8 canonical JSON with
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

`streamBundle(memory, root, limits)` emits that same v1 encoding incrementally.
`exportBundle` collects this stream for callers that need one byte array; there
is no second codec. The byte budget is checked before emitting each chunk and
the value budget bounds traversal. Streaming consumers must discard partial
output on failure. Additional export memory consists of graph traversal indexes,
the current encoded value, and the consumer's buffering; it is not independent
of graph size or the largest value. Import still receives a complete byte array
and validates it in isolated memory. Canonical comparison proceeds one value at
a time without constructing another complete encoded string.

### Assembly root and startup

`buildAssembly(path)` reads the assembly YAML, selected catalog descriptors,
and native sources without credentials or provider calls. It creates an
`assembly-v1` root containing `entry`, optional `startup: true`, `permissions`,
`limits`, installed `components` IDs, optional `models` reference, and a
`composition` reference. The separate `composition-v1` root contains
`entry` (native name or null), `routines`, `exports`, and external Tool
`requirements`. It does not contain machine model connections or permissions.
The source compiler selects definitions reachable from the entry and explicit
exports, normalizes them, and retains rendered-reference edges. Selected callable
definitions are sorted by name; source paths are absent.
Catalog preference is retained within the declared connection selection.

`loadBundle(bytes, installed, keys, send)` checks that root, reads its definitions,
connects selected models with receiver credentials, resolves installed components,
and validates native dependencies, grants, callable contracts and entry. Exported
and textually referenced definitions are validated too. Loading
does not invoke the entry. Native JavaScript routines carry their code in the
composition and bind to the receiver's code runtime. External host Tools remain
resource requirements: the bundle carries their IDs, not their implementations.
Receiving bindings supply versions, schemas and ports, which accepted calls
then pin. A component ID alone does not promise portable code behavior.

`loadAssembly(path, ...)` is build followed by this loader. `openAssembly` uses
the same binding operation and constructs selected machine-bound capabilities
before native binding and installation recovery. CLI, server, and desktop source
startup build bytes first and enter this common path. The CLI and
server can also open already built bytes. Entry selection has one owner: the
assembly root. Source YAML is not a competing runtime declaration. Native
composition identity remains `routine-v1`.

The host constructs the machine, checks its configured and active bindings, and
admits the built assembly closure before startup. `Machine.value(address)` can
then read compiled definitions, including rendered references, after restart.
Pure loading validates and prepares bindings; durable admission belongs to the
machine's journal. Neither step dispatches the entry by itself.

### Build stages and installed compositions

[Compiler.compile](../routines/compile.ts) resolves source semantics and emits
pending values with symbolic content dependencies. [link](../machine/memory/link.ts)
resolves addresses and publishes the complete validated batch into builder
memory. It has no knowledge of routines, models, or grants. This intermediate
form exists only during build. [buildComposition](../routines/build.ts) orchestrates
both stages and emits the common bundle. Assembly build and the development
Tools use this same function.

`Machine.admit(bytes)` accepts a graph without making it executable. It records
`content.added` with an explicit root reference and its new dependencies through
History's existing atomic append. Repeated admission of the same root is a
no-op. `Machine.export(root)` exports that content closure; `Machine.export()`
exports the history tip, including previously admitted content. There is one
journal and one immutable value index.

`Machine.install(bytes, permissions)` validates a `composition-v1` root, binds
its native routines to the receiving catalog and granted Tools, and constructs
an `installation-v1` root. That root contains the composition reference, grants,
effective Target snapshots, and callable exports with their required permissions.
An export retains `conversation: true` when its native definition declares that
interaction mode. This derived metadata lets clients select a supported interface
without parsing source or assigning special behavior to an agent role.
It contains no credentials or implementation objects. Instruction-only exports
remain readable content. The native loader lives in [routines/load.ts](../routines/load.ts),
outside generic memory and Control.

[Installations](../machine/installations.ts) derives accepted installations from
History's admitted roots. It prepares bindings, durably admits the installation
closure, then publishes callable bindings. A failed or uncertain append publishes
none and stops the live machine; reopening reconstructs what actually committed.
Generic admission refuses installation roots, which require binding and grants.
On execution-capable reopening, the loader must reproduce recorded targets from
the retained composition and explicit host resources. Packaged resource Tools
are reconstructed from content. Changed or missing host resources fail before
dispatch; they do not prevent independent compatible installations from loading.

[Bindings](../machine/control/bindings.ts) owns configured implementations and
forbids changing an existing ID's meaning. Installed native IDs include the bound
composition address and local name. A new revision therefore coexists with the
old one; pending calls retain their original targets. Startup keeps its declared
entry IDs and existing conversation compatibility checks. `startInstalled`
selects an accepted export and uses ordinary Control execution and limits.
There is no second scheduler or installation database.

Native libraries can be combined in a source build or imported through their
public callable or instruction exports. An optional composition `imports` array contains
`{name, composition: Reference, export}`. The alias is local to the caller;
the explicit composition reference retains the library's closure in the same
bundle. A private routine cannot be selected as an import. Imported composition
scopes remain separate, so equal local names do not collide. Nested imports and
diamonds use the same bound dependency identity, with a 128-level load bound.

`build_agent` resolves an accepted installation to its composition content before
building an import. It does not copy that installation's grants, model connections,
or execution state. Loading binds every dependency under the receiving grant.
The effective dependency targets and required child permissions participate in
the caller's identity. Updating a library therefore cannot change a previously
built caller. A standalone consumer bundle includes the declared dependency
closures and can be installed without separately installing its libraries first.
Reusing a separately installed library on the same resources shares its binding.

JavaScript routines carry source under `language: javascript` and implement the
existing Step contract. They can call local or imported routines and declared
Tools; model routines can call them. [Tools](TOOLS.md#portable-javascript-routines)
owns their execution bounds. Arbitrary host modules, native binaries, other code
runtimes remain separate contracts. Public imported definitions can also be
read by address through [Content](CONTENT.md). The development journey
and authority boundaries are in [Development](DEVELOPMENT.md).

### Packaged resources

A native composition may retain read-only files in an optional `resources`
array of `{uri, mimeType, blob: Reference}`. The reference selects a separate
canonical base64 string in immutable Memory. Two descriptors with equal bytes
share that value even when their URI or MIME type differs. Its identity is the
existing SHA-256 of canonical JSON string encoding, **not** a raw-byte digest.
The root explicitly owns these references, so the common closure carries them
through exchange, installation, history export and restoration.

Vocabulary follows [MCP resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources):
"Each resource is uniquely identified by a URI" and binary contents use `blob`
with `mimeType`. The official [Python SDK](https://github.com/modelcontextprotocol/python-sdk/blob/main/src/mcp/client/session.py)
calls the operation `read_resource`. Checked 2026-09-26. Berry uses these names;
this native Tool is not an MCP server endpoint or a new protocol implementation.

`buildComposition` accepts resource contents as its last optional argument:
`[{uri, mimeType, blob}]`. `build_agent` accepts the same `resources` field.
Assembly YAML instead supplies `[{uri, mimeType, path}]`; the host reads those
explicit regular files during build. Physical paths are absent from the bundle.
The compiler still handles source semantics; generic linking and memory do not
interpret resource URIs. Resources are sorted by URI, have unique canonical
absolute URIs without credentials, and require valid MIME and canonical base64.
Empty files are represented by the empty base64 string. All content remains
within the existing bundle byte/value limits; no version marker or codec changes.

When resources are present, `read_resource` is an internal callable alias,
reserved against source, host requirement and import-alias collisions. A model
or JavaScript routine declares it in `tools`. The native loader creates one Tool
binding for that composition's exact resource set and definition. Its addressed
identity participates in native composition identity and accepted grants. It
uses ordinary Control call scheduling, validation, recording and limits.
Reopening rebuilds it before comparing the complete installation description.
Imported libraries retain their own resource scope; compatible imports share
one effective binding. The caller cannot read a different installed library's
files by guessing its URI. Reading has no host filesystem or network authority.

`read_resource({uri, encoding?})` accepts only the declared URI enum. The default
`base64` returns `{parts: [{mediaType, raw}]}` through the existing media contract.
`utf8` strictly decodes bytes to `{parts: [{text}]}` and rejects malformed UTF-8.
It preserves a leading BOM; decoding does not rewrite stored bytes. Model adapters
decide whether the selected MIME/modality can be sent to that model. Resource
content is not automatically inserted into instructions or the context window.

[The resource example](../bundles/resources/main.md) calculates a report from
packaged JSON without inference. [Tests](../tests/resources.test.ts) cover shared
bytes, empty files, corrupt content, URI scope, revisions, restart, transfer,
library reuse, development Tools, and both SDKs' image Tool-result encoding with
controlled responses. This is a finite packaged-content contract. Loading an
installation still materializes its closure; individual files are read in full
and Tool results retain that content in history. Streaming large files, a binary
codec, mutable application data and graphical resource serving remain
separate work.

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

Tests in [bundle storage](../machine/memory/bundle.test.ts) and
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

The implemented native composition path is:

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
The assembly selects the main entry; reusable composition roots declare their
own optional entry and exports. Supporting additional packaged code runtimes and interfaces
remains a product requirement beyond the implemented native loader.

Machine assembly provides the selected resources and permission ceiling. A
bundle declares requirements; installation checks and binds them. A declaration
cannot supply an absent executor or grant itself access. Model requirements
resolve through the shared catalog; execution records the effective selection.
Portable source and host-specific resolved bindings have different purposes.

## Source composition requirements

### Selected source build contract

The implementation uses the existing `name` and `description` vocabulary.
MCP explicitly permits dotted tool names, including `admin.tools.list`
([Tool Names](https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool-names),
checked 2026-09-26). Agent Skills names instruction bodies and metadata separately
([specification](https://agentskills.io/specification), checked 2026-09-26).
These references establish vocabulary; Berry source linking has its own rules.

Definition names are explicit logical identities, independent of file paths.
Dots introduce scopes: `quality.task` resolves bare `check` as `quality.check`
first, then an exact global name, then a unique leaf name. Ambiguity is an error.
Two libraries may have `quality.check` and `nutrition.check`. Qualified references
select exactly; source paths are retained for diagnostics and never become runtime
IDs. Host binding names must not collide with source identities.

Source files use YAML frontmatter followed by instructions. A definition with
`model` is a native routine. A definition with only `name` and `description` is
reusable instructions and cannot be invoked. Both have exactly one identity.
Physical loading reads explicitly selected files or recursive Markdown directories;
it refuses symlinks and keeps non-Markdown files outside this source mechanism.

The two selected authoring forms reuse the legacy spellings as explicit Berry
syntax: a standalone `{{name}}` includes only the target's instruction body;
`[[name]]` renders its name, description and immutable compiled-definition address.
Fenced code, same-line inline code and escaped markers remain literal. Included references
resolve in the included definition's scope. Neither operation inherits tools,
models or grants. Missing or ambiguous dependencies fail during build.

Assembly `entry` and optional `exports` select the source roots. Follow native
tools, summary routines, and textual references to choose the definitions needed
for those roots. Inline-only instructions are copied into their consumer; their
unused callable dependencies do not become requirements. Additional native entries
used by opaque host code must be explicit exports. Unreachable definitions are
excluded, so changing one does not change built bytes or accepted native versions.

A compiled definition contains its normalized `source` and a `references` array
of explicit content edges for rendered references. The rendered address identifies
this compiled definition; it does not claim to be a resolved runtime Target.
Model selection and external binding versions are pinned by native composition
on the receiver. The composition root contains all selected callable definitions
and explicit exports. Native call references remain logical names within that
closed composition, supporting self and mutual calls without recursive hashes.

Inlining and rendered-reference cycles fail deterministically. Runtime call
cycles remain legal and bounded by Control. Compilation bounds dependency depth
and expanded text before allocating an unbounded result. Source build and bundle
load use the same normalized-definition validators; the previous direct-definition
artifact reader is replaced, keeping markers at v1.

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

Instruction-only guidance is reusable without requiring an inference just to
load it, using the definition form specified above. Real code expresses exact control
flow, and instructions express model-directed behavior.

Select the content required by declared entries and explicit library exports,
including capabilities available for later discovery. Excluding unrelated source
must not accidentally discard those deferred dependencies. Pin the resulting
composition and accepted call targets. Preserve supported recursive routine
calls; an inclusion cycle and a runtime call cycle are different problems.

The source compiler implements the selected notation above; parsing a definition
alone does not expand its instructions. [Source tests](../tests/source.test.ts)
cover scoped selection, deterministic output, inclusion, rendered dependencies,
literal forms, ambiguity, call recursion, rejected content cycles, and failed
publication. [Addressed reads](CONTENT.md) now make retained metadata references usable
within the explicitly selected composition. Development
markers stay at v1, including `routine-v1`.

## Installation, activation, and invocation

Installation makes a built capability available under the machine's resource
and permission rules. Activation selects its instructions and permitted
interface for current work. Invocation starts a particular operation through
the callable boundary. These are separate transitions with explicit owners.

The Agent Skills specification names "Progressive disclosure" and separates
"Metadata", "Instructions", and "Resources"
([primary source](https://agentskills.io/specification#progressive-disclosure),
checked 2026-09-26). [Content](CONTENT.md) specifies the native foundation: ordinary metadata
references identify readable definitions; `load` reads their values, and the
native context presents their already-granted interfaces. Skills remain a role
for this mechanism, not a separate primitive or source declaration.

Activation must record the selected content and dependencies needed to establish
what informed subsequent decisions. It must not rewrite accepted calls or
expand the current grant. Selected content references live in Context; retained values
remain available after context reduction and restart. Releasing a reference
changes subsequent exposure without undoing accepted calls. An ordinary file read must not silently
install executable code. Calls to activated capabilities still use Control's
single scheduling and concurrency boundary, including complete parallel batches.

An iteration installs a distinct immutable composition for subsequent work.
Previous installations and accepted calls retain their recorded targets and
data. Selecting a replacement is explicit; automatic update, removal, migration,
and host-resource retirement require their own contracts. Development iterations
do not authorize rewriting user history.

## Legacy evidence and current boundaries

The source paths in this section were inspected on 2026-09-26. The protected
legacy remains a read-only reference, not an implementation dependency.

| Boundary | Legacy evidence | Current native path |
| --- | --- | --- |
| Source library | [Source reader](../berry/composition/source.ts) recursively collects definitions with container paths; a file may hold several definitions. | [Loader](../composition/load.ts) recursively reads Markdown sources; [parser](../routines/parse.ts) reads one definition per file. The compiler resolves explicit logical names. |
| Inline instructions | [Compiler](../berry/compiler/compile.ts) expands a standalone `{{selector}}`, resolves included references relative to their source, and preserves fenced examples. | [Compiler](../routines/compile.ts) expands instruction bodies in their logical source scope without inheriting callable requirements. |
| Rendered reference | The compiler turns `[[selector]]` into `name`, `description`, and the compiled descriptor address; it also retains a graph dependency. | The compiler renders normalized metadata; the generic linker resolves its address. Admission retains the referenced definition for lookup after restart. |
| Bundle | [Seed build](../berry/composition/seed.ts) selects a root closure, compiles, links, and exports it through [bundle storage](../berry/memory/bundle.ts). | The same native build and closure encoder serve [assembly](../composition/assembly.ts) and dynamic [installation](../machine/installations.ts). Resource binding pins effective model settings and tools. |
| Activation | [Descriptor loading](../berry/processor/compile.ts) presents instructions and adds the descriptor's direct callable interface while its read receipt remains in context. | Routine instructions and offered tools are fixed at construction. Reading Markdown does not change that interface. |
| Creation during execution | [Build](../berry/composition/build.ts) compiles visible source into an immediately callable descriptor. | [Development Tools](../routines/development.ts) build, install, start, and inspect through the ordinary machine contracts. Accepted exports remain callable after reopening. |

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
immediate invocation, and activation lifetime. The earlier comparison identified
literal markers, unresolved textual references, and unpruned routine selection
in the previous new source path. Source compilation now addresses those gaps;
durable admission addresses the additional gap identified in
[the foundation review](FOUNDATION_REVIEW.md#the-material-gap). These legacy checks made
no provider requests and do not establish task quality.

## Ownership and remaining decisions

| Responsibility | Boundary |
| --- | --- |
| Immutable content, references, closure, linking and byte framing | `machine/memory/`; History adds journal acceptance and ordering. |
| Native source semantics, metadata rendering, composition build and resource binding | `routines/`, using public machine contracts. |
| Physical source and packaged-file access during build | `composition/load.ts`; built loading needs no source filesystem. |
| Code execution, future resource serving, and isolation | Adapters implementing declared resource contracts. |
| Host construction, startup resource selection, and cleanup wiring | `composition/`; declarations remain data. |
| Agent discovery and development instructions, semantic trigger policy | Installed agents and libraries. |
| Accepted installation state | `machine/installations.ts`, projected from History; `machine/control/bindings.ts` owns configured implementations. Host-resource lifetime remains later work under [Resources](RESOURCES.md). |
| Invocation scheduling, accepted state, grants, limits, and recovery | Existing Control and History boundaries. |

The implemented foundation covers memory, closure, compilation/linking, common
bundles, startup admission, native installation, pinned library imports, bounded
JavaScript bodies, read-only packaged resources, addressed context loading, and a bounded development journey. A replacement binary codec,
other code runtimes, general skill-directory ingestion, automatic updates, and
process/resource lifetimes remain separate work. Existing v1 markers
remain unchanged; actual user history and protected legacy are not migrated.

[Source](../tests/source.test.ts), [bundle](../tests/bundles.test.ts), and
[installation](../tests/installations.test.ts) witnesses cover deterministic
builds, source rejection, two startup entries, shared definitions, revisions,
receiver-specific catalog bindings, restart, and failed admission. The native
development journey also passed with an actual provider, including two revisions,
separate-process reopening, and history restoration; details and limits are in
[Development](DEVELOPMENT.md#verification). [Content](CONTENT.md) lists address-loading witnesses and current scope boundaries.
