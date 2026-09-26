# Composition terminology and storage layers

Date: 2026-09-26.
Status: primary-source research and a naming recommendation, not an adopted
installation API or a replacement for the accepted product vocabulary.
The subsequent native installation implementation is specified in
[Development](DEVELOPMENT.md); this survey does not define extra package containers.

[Product frame](../PRODUCT_FRAME.md) defines agents and reusable routines.
[Bundles](BUNDLES.md) defines the implemented content graph and byte format.
This review distinguishes their roles from distribution, extension, and storage.
The resulting architectural choice and implementation order are in
[Long-term foundation](FOUNDATION_REVIEW.md).
Sources below were fetched on the date above. Product support was checked in
documentation, not by installing and testing the compared products.

## What the agent ecosystem names

| Primary source | Observed terminology | Consequence for Berry |
| --- | --- | --- |
| [OpenAI plugin architecture](https://developers.openai.com/plugins/concepts/plugins) and [packaging](https://developers.openai.com/plugins/build/plugins) | A plugin is a package people install and share. It groups skills, MCP connections, optional UI integration and lifecycle hooks. | `Plugin` fits a user-installed extension; `package` describes how related components are distributed together. |
| [Claude Code plugins](https://code.claude.com/docs/en/plugins) | Skills, agents, hooks, MCP servers and other components can be installed and loaded as one plugin. | A plugin may contain agent definitions as well as reusable capabilities. It is not itself necessarily one running agent. |
| [Agent Plugins specification](https://agent-plugins.org/specification) | The terminology table calls a plugin a "Package unit". Its portable component types are skills and MCP server entries, with client-specific extension namespaces. | A concrete interoperability reference for future import. Its portable core does not define Berry native routine execution or graph memory. |
| [Agent Skills](https://agentskills.io/home) | Instructions and supporting resources are discovered through metadata and loaded on demand. | `Skill` describes discovery and procedural guidance; it is not a synonym for every callable routine or distribution unit. |
| [Google ADK plugins](https://adk.dev/plugins/) | A plugin is a "custom code module" with callbacks applied across a runner's agent workflow. | The word also names runtime extension behavior. Product context matters; there is no single identical plugin contract across these sources. |
| [MCP Bundles](https://github.com/modelcontextprotocol/mcpb) | A `.mcpb` archive carries a local MCP server and its manifest for installation. | `Bundle` is already used for a transport artifact, but Berry's format and supported roots are different. |

Agent Plugins separates its portable package layout from distribution,
installation, permissions and client experience in its
[overview](https://agent-plugins.org/). Adopting its name does not settle those
contracts for Berry. Conformance would require a deliberate implementation;
using the same English word establishes no format compatibility.

## What classical platforms name

These are comparisons of documented contracts, not terms to copy wholesale into
the product.

| Platform and source | Meaning | Closest Berry role |
| --- | --- | --- |
| Windows [MSIX](https://learn.microsoft.com/en-us/windows/msix/overview) | A deployment package carries payload and a manifest describing identity, dependencies, capabilities and extension points. | A future installable distribution of a composition. Its contents and installation policy are distinct. |
| Windows [DLL](https://learn.microsoft.com/en-us/windows/win32/dlls/dynamic-link-libraries) | A module containing reusable functions and data, with exported and internal functions. | A library of routines has a similar reuse role. Native routine invocation has Berry's execution and authority contracts; the DLL analogy supplies neither an ABI nor shared-process semantics. |
| Apple's archived [Bundle Programming Guide](https://developer.apple.com/library/archive/documentation/CoreFoundation/Conceptual/CFBundles/AboutBundles/AboutBundles.html) | A bundle organizes code and resources in a directory. Applications, frameworks and plug-ins use bundle structures. In this guide, a package means a directory Finder presents as one file. | One container mechanism can serve several behavioral roles. Apple's filesystem bundle is not Berry's serialized graph closure. |
| Debian [binary packages](https://www.debian.org/doc/debian-policy/ch-binary.html) and [shared libraries](https://www.debian.org/doc/debian-policy/ch-sharedlibs.html) | A package contains installable files and package metadata. Libraries and their runtime dependencies are distributed through packages. | `Library` and `package` describe different aspects; a library can be delivered in a package. |
| Windows [services](https://learn.microsoft.com/en-us/windows/win32/services/services) and systemd's [service contract](https://github.com/systemd/systemd/blob/main/man/systemd.service.xml) | Services have managed startup and lifecycle. A systemd oneshot service may finish its action without leaving an active process. | Background reflection is an agent role with managed work, not a new content format or necessarily a perpetual inference loop. |

The same artifact can be a package for installation, contain a library for reuse,
and provide a plugin through a host's extension contract. These are not mutually
exclusive classes. A framework is likewise not a necessary next container level:
Apple's guide uses it for a shared library together with associated resources.

## The CS distinctions

`Package` is overloaded even before AI. The [Python packaging glossary](https://packaging.python.org/en/latest/glossary/)
distinguishes a distribution package from an import package. The former is an
installable distribution; the latter is a module that can contain other modules.
[Node.js](https://nodejs.org/api/packages.html) gives packages a directory boundary
and supports explicit entry points and exports. Consequently, saying "package"
still requires specifying its identity, boundary and purpose.

`Library` describes reuse. GNU's [archive documentation](https://sourceware.org/binutils/docs/binutils/ar.html)
describes libraries as holding "commonly needed subroutines". A library is not
defined by the absence of models, a particular archive format, or a lifecycle
manager. A group of Berry classifiers can accurately be called a library.

Compilation translates authored definitions into an accepted representation;
linking resolves relationships between definitions. The [LLVM tutorial](https://llvm.org/docs/tutorial/MyFirstLanguageFrontend/index.html)
illustrates a compiler frontend and code generation. GNU [ld](https://sourceware.org/binutils/docs/ld/Overview.html)
"ties up symbol references". These are process names. A source compiler is not
the library or plugin it compiles. Berry can combine parsing, name resolution,
instruction expansion and emission in one implementation without inventing
separate managers for every phase.

A graph closure is the reachable set under a chosen edge relation. Nix's
[glossary](https://nix.dev/manual/nix/2.33/glossary#gloss-closure) explicitly separates
the dependency closure from a package and from its serialized store path. This
is the relevant closure meaning here; it does not imply capturing every live
host resource or every dependency on an external service.

## From bytes to Berry compositions

Bytes are a representation, not by themselves a disk, a filesystem, or a
durability guarantee. Separate the logical data model from where a particular
host stores its encodings.

### Logical structure

| Layer | Meaning in the inspected implementation | Owner |
| --- | --- | --- |
| Encoded bytes | Canonical JSON encoded as UTF-8; a byte sequence has no agent semantics by itself. | [Value encoding](../machine/memory/value.ts) |
| Immutable value and address | A JSON value is copied, validated and frozen. Its address is SHA-256 of its canonical encoding. Equal canonical values deduplicate. | [Value](../machine/memory/value.ts), [Memory](../machine/memory/memory.ts) |
| Explicit content graph | Exact singleton `$ref` objects create edges between addressed values. Address-looking text is ordinary data. | [Memory](../machine/memory/memory.ts) |
| Selected root and closure | Following the declared edges from a root chooses the content to include. Closure is computed, not another independently mutable stored entity. | [Memory](../machine/memory/memory.ts) |
| Root interpretation | A loader validates that the graph describes the required kind of content: an assembly, history, or another explicitly supported contract. | [Assembly](../composition/assembly.ts), [History](../machine/history/history.ts) |
| Accepted behavior and execution | Bind receiver resources, check grants, and create bounded executions through the callable boundary. Stored content alone does not dispatch work. | [Assembly](../composition/assembly.ts), [Control](../machine/control/control.ts) |

Bundle serialization crosses these layers; it is not an extra physical storage
tier between graph memory and execution:

```text
immutable values + explicit content references
                    |
             selected root closure
                    |
                 encode
                    v
               bundle bytes
                    |
          import and validate closure
                    v
          immutable addressed values
                    |
          validate the root's contract
                    v
     interpret as assembly, history, or data
```

The [IPLD data model](https://ipld.io/docs/data-model/) is a close conceptual
comparison: structured values, hash-based links, traversal, and separate codecs
and schemas. [Merkle DAGs](https://docs.ipfs.tech/concepts/merkle-dag/) describe
the resulting immutable content graph. Berry's current content-reference graph
has this shape. Runtime call recursion remains representable through logical
names inside a composition; it does not require cyclic content hashes.

For byte exchange, [CAR](https://ipld.io/specs/transport/car/carv1/) serializes
addressed blocks with declared roots. CAR permits collections that do not form
a complete coherent graph. Berry v1 instead requires exactly one root's complete
closure in canonical order. [Git bundles](https://git-scm.com/docs/git-bundle)
also transfer addressed objects and references; they can be self-contained or
declare prerequisites. These are supporting precedents, not compatible formats
or a reason to add their optional mechanisms to Berry.

### Current physical persistence

[Memory](../machine/memory/memory.ts) is currently a `Map` of addressed JSON
values in the host process. It implements the logical content contract; it has
no disk driver, filesystem namespace, database connection or independent durable
write operation. A standalone build also uses this class without any history.

For running-machine history the implemented path is:

```text
History commit + newly introduced values
    -> Store.append(sequence, encoded record)
    -> FileStore: a transaction in the SQLite commits table
    -> a database file managed through the host filesystem
    -> host storage

after successful append:
    -> publish values and commit into History's Memory index
```

[History](../machine/history/history.ts) rebuilds that index when reopening its
[Store](../machine/history/store.ts). [FileStore](../adapters/stores/file.ts)
persists journal records; it is not a separate persistent object table keyed by
content address. The alternative [MemoryStore](../adapters/stores/memory.ts)
implements the journal contract in RAM. Neither `Memory` nor `MemoryStore`
should be interpreted as a promise of persistent hardware memory.

In the inspected path, the host filesystem is below persistence. Its
[Linux VFS counterpart](https://docs.kernel.org/filesystems/vfs.html) supplies
path lookup and file operations. Berry's addressed values instead provide
content identity and explicit graph relationships. A filesystem-like directory
view could be built over such data, but directories and path mutation are not
part of the present `Memory` contract. This is why "object store" is a closer
description than "disk" or a claim to implement an ordinary filesystem.

The [Git object database](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects)
is another useful comparison. Git's book calls its core a content-addressable
filesystem and immediately explains the underlying key-value object store.
That terminology does not establish a POSIX filesystem interface for Berry.

The present value algebra is JSON with a reserved reference form, not an
arbitrary raw-byte block API. A large-media blob or chunk store would need an
explicit contract if demonstrated needs justify it. The universal fact that
encodings consist of bytes does not establish that such an API already exists.

## Naming recommendation

Retain the user's established `Memory`, `routine`, `agent`, and `bundle` names.
Document their contracts precisely. Treat the following as different questions,
not a demand for another implementation class at every row:

| Question | Recommended term |
| --- | --- |
| What immutable content is stored and linked? | Value, reference, graph memory |
| What selected content is encoded for exchange? | Bundle |
| What complete behavior does the person run? | Agent |
| What native callable behavior can be reused? | Routine |
| What related capabilities can compositions reuse? | Library, as a descriptive role |
| What guidance does an agent discover and activate? | Skill, when its discovery and activation contract is supplied |
| What named content is installed and managed together? | Package, if a distinct distribution contract is needed |
| What extends a host agent through an extension contract? | Plugin, as the installed extension role |

For Berry's broad deployment unit, `package` is more neutral than `plugin`:
it can carry a standalone agent, a routine library, or both. For the user's
"extend my assistant" journey, `plugin` matches the inspected OpenAI and Claude
terminology more closely. A library remains an accurate description of reusable
contents. None of these should replace `bundle` at the storage boundary, where
the same mechanism also carries ordinary data and selected history.

These roles may be represented by one root contract with the metadata it needs.
Do not add a `Package -> Plugin -> Library -> Bundle` wrapper hierarchy merely
to reflect vocabulary. Distribution identity and lifecycle are not derived
automatically from the graph's content address. Installation, activation,
invocation and running state retain distinct meanings even if they share bytes.

Before adopting a public installation noun, specify the actual operation:
whether it only makes reusable entries available, registers an independently
working agent, or does both; which exports are public; which external resources
are required; and what is accepted atomically. Those choices determine the
contract. Naming research alone does not authorize a registry, updater, new
filesystem, new serialization, or changes to existing v1 markers.

## Legacy compiler, linker, and build

The protected implementation provides a useful separation of responsibilities:

| Owner | Inspected behavior |
| --- | --- |
| [Source reader](../berry/composition/source.ts) | Reads containers, retains source paths for scoped selection, and parses definitions. |
| [Compiler](../berry/compiler/compile.ts) | Resolves source names, expands instructions, renders descriptive metadata and emits a symbolic `RelocatableGraph`. It knows the native descriptor format. |
| [Linker](../berry/compiler/link.ts) | Resolves symbols in a dependency DAG, substitutes address bytes, edge indices or textual references, and appends final blocks from dependencies toward the root. It does not import routine or model contracts. |
| [Startup build](../berry/composition/seed.ts) | Selects source, compiles, links in temporary memory and exports a bundle. |
| [Build tool](../berry/composition/build.ts) | Accepts visible source blocks, invokes the same compiler and linker, and returns a descriptor address in the running machine's memory. Its selected entry is fixed to `main`. |

`Build` is the overall operation; compilation and linking are stages within it.
This separation is meaningful because the compiler understands authored
behavior while the linker understands symbolic dependencies and final content
identity. The legacy linker also handles a real representation concern: edge
indices and embedded addresses cannot be emitted before child addresses are
known. The native runtime reads descriptors rather than reparsing frontmatter.

At audit time the new compiler combined source compilation with
content linking and publication into temporary `Memory`. Its private `compile`
procedure resolved rendered references, hashed the resulting definitions and
accumulated values. Assembly build added the selected
machine resources and encoded the root closure. That function boundary
therefore combined stages that the legacy implementation made explicit. Fewer
files do not by themselves establish a better decomposition.

The legacy content substrate is also more general in one specific respect:
[Block](../berry/memory/block.ts) is opaque bytes plus a separate canonical edge
set, and [Memory](../berry/memory/memory.ts) depends on a `ByteStorage` contract.
The new substrate is addressed immutable JSON with recognized reference objects;
its durable journal is owned by History. The new implementation is smaller for
its current structured-data use, but arbitrary binary block storage is not an
implemented equivalent. JSON is a representation choice, not a consequence of
graph mathematics. Neither choice by itself requires a new filesystem.

The comparison also exposes constraints that should not be copied:

- Legacy descriptor tools become content edges to other descriptors. Recursive
  routine calls consequently create a hash dependency cycle rejected by its
  linker. Current composition names can represent such calls independently of
  the acyclic content graph.
- Legacy linking writes each successfully visited dependency immediately. A
  later unresolved symbol can leave unrooted blocks in memory. Current source
  compilation prepares and publishes its values only after successful linking.
  This is publication atomicity, not a statement about a standalone Memory's
  durability.
- Legacy source selection follows inline inclusions into their descriptors and
  callable dependencies. An inline-only guide can therefore require a tool that
  the consumer never inherited. Current inclusion copies the body without
  importing that guide's tool requirements.
- Legacy source compilation and descriptor interpretation couple tool edges
  with the callable surface. Berry's new grants must remain an explicit
  acceptance decision, separate from content reachability.

At audit time the new path lacked the legacy journey of building during execution
and invoking the result. Startup loading returned fixed bindings and discarded
its temporary graph rather than admitting it into History's Memory. Source
linking alone could not close that boundary. Journaled admission and native
installation now make built definitions readable and accepted exports callable.
A printed address still grants no authority and does not activate a skill.

The recommended build boundary is:

```text
source inputs + selected roots
    -> compile authored definitions and their symbolic dependencies
    -> link immutable content references and validate the closed result
    -> encode the bundle

bundle + receiving machine resources and grants
    -> validate and bind/install
    -> invoke an accepted entry
```

Keep the compile/link distinction explicit, even if a small implementation
initially uses procedures in one module. Extract a shared linker when it can
own content resolution independently of the routine source language. Do not
copy the old relocation encoding, add a persisted intermediate format, or build
a plugin/package hierarchy merely to obtain the same file names. Runtime
resource binding belongs after content build and remains distinct from linking
content addresses.

The implemented separation now follows that boundary: [Compiler](../routines/compile.ts)
emits pending definitions, [link](../machine/memory/link.ts) resolves and atomically
publishes their content, and [buildComposition](../routines/build.ts) encodes the
bundle. [Installations](../machine/installations.ts) owns accepted installation
metadata projected from History. The development Tools and assembly build share
the same build; the existing JSON encoding and all v1 markers remain unchanged.

## Verification

The local conclusions were checked against `value.ts`, `memory.ts`, `bundle.ts`,
`history.ts`, both Store adapters, and assembly build/load. The existing memory,
bundle and history unit tests were run separately: seven passed. They cover
closed publication, canonical encoding and closure, corruption rejection, and
history value deduplication. This establishes the inspected storage behavior,
not interoperability with the compared formats or a delivered plugin installer.

A separate in-memory comparison imported both implementations without changing
legacy files or opening user storage. Four assertions passed: arbitrary binary
blocks versus JSON values; recursive call representation; failed-link publication
behavior; and the requirements of inline-only instructions. The legacy failed
link retained one successfully appended leaf after an unresolved sibling; the
new failed rendered-reference cycle published zero values.
