# Long-term foundation: content, build, and agent composition

Date: 2026-09-26.
Status: research and architectural decision. Steps 1–6 have an implemented
native journey, now including addressed reads and retained context references.
A replacement binary codec and broader integrations remain proposals. No version change or user-state migration is authorized.

[Bundles](BUNDLES.md) and [History](HISTORY.md) remain the implemented contracts.
[Terminology](TERMINOLOGY.md) contains the broader naming survey, storage map,
and legacy code comparison. This document makes the resulting choice explicit.
[Development](DEVELOPMENT.md) describes the delivered installation API and
creation journey. Code comparisons below retain the audit-time observations;
the completion section records which gaps were closed afterward.

## Recommendation

Build Berry around immutable, content-addressed graph memory, with structured
values, binary content, and explicit content links. Keep encoding, persistence,
root interpretation, and execution as separate responsibilities. Use bundles
for selected closed content; use a compiler and content linker as stages of one
build operation; bind machine resources and accept grants after loading.

The legacy separation of compiler, linker, and build is worth preserving. Its
opaque block encoding, relocation instructions, and descriptor layout are not
required by that separation. The current implementation's explicit references,
closed batch preparation, independent call graph, and journal acceptance rules
are worth preserving too.

This is an engineering judgment against Berry's requirements. Neither graph
theory nor an agent packaging standard uniquely determines this architecture.
The evidence supports its boundaries; it does not prove one universal optimum.

## What the AI ecosystem establishes

Sources were retrieved on the date above. These are documented contracts and
inspected source, not installation tests or claims about market share.

| Reference | Verified contract | Application to Berry |
| --- | --- | --- |
| [OpenAI plugins](https://developers.openai.com/plugins/concepts/plugins) | Describes plugins as "the packages people discover, install, share, and publish"; they combine skills, MCP capabilities, and optional interfaces. | A user-facing extension unit can contain several kinds of component. |
| [Claude Code plugins](https://code.claude.com/docs/en/plugins) and [Gemini CLI extensions](https://geminicli.com/docs/extensions/) | Group agent capabilities, instructions, tools, and hooks for installation. Product names and component conventions differ. | Support ecosystem formats at explicit import or adapter boundaries. A product's package layout need not become machine memory. |
| [Agent Plugins](https://agent-plugins.org/specification) | Calls a plugin a "Package unit". Its portable core defines skills and MCP server entries, with client extension namespaces. | A relevant distribution contract; its portable core is narrower than Berry's native executable compositions. |
| [Agent Skills](https://agentskills.io/specification) | Defines metadata, instructions, supporting files, and "Progressive disclosure". | Discovery and activation can expose a routine library without loading all instructions into every model context. |
| [MCP resources](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) | Carries text or binary content; the JSON protocol represents binary using base64. | A JSON protocol and binary content are compatible. Transport spelling does not dictate physical storage. |
| [A2A](https://a2a-protocol.org/latest/specification/) | Agents discover capabilities and exchange tasks and content without access to each other's internal state, memory, or tools. | An external agent can remain behind its own harness. Interoperation does not require compiling its internals into Berry routines. |
| [Google ADK artifacts](https://adk.dev/artifacts/) and [artifact service source](https://github.com/google/adk-python/blob/main/src/google/adk/artifacts/base_artifact_service.py) | Binary artifacts have a storage service separate from session state. The source exposes save/load and metadata contracts. | Persistent content deserves a boundary independent of one conversation's state. This is not evidence that ADK uses Berry's graph model. |

Across the reviewed Agent Plugins, Agent Skills, MCP resources, and A2A
specifications, a common executable format for an entire agent's internals or a
universal machine-memory format was not found. Their specified boundaries are
packaging, activation guidance, resources, and interaction. This observation is
limited to those sources as of this review.

Consequently, AI-era terminology should govern agents, skills, tools, models,
and plugins. Content addresses, codecs, graph closure, compilation, and linking
still have useful established CS meanings below those product contracts.

## What storage and toolchain precedents establish

| Primary source | Relevant evidence | Boundary of the comparison |
| --- | --- | --- |
| [IPLD data model](https://ipld.io/docs/data-model/) and [kinds](https://ipld.io/docs/data-model/kinds/) | A JSON-like abstract model adds "bytes, and links"; links identify other blocks. | Closest reference for a generic logical content model. It does not require Berry to run a distributed network. |
| [IPLD codecs](https://ipld.io/docs/codecs/) | Serialization is separate from the data model; DAG-CBOR and DAG-JSON serve different encodings. | A structured graph does not imply JSON must be its permanent physical encoding. |
| [CAR](https://ipld.io/specs/transport/car/carv1/) | Serializes roots and addressed blocks. Completeness and deterministic ordering are not universally required by the base format. | Berry's exact-closure and canonical-order guarantees would require an explicit stricter profile. |
| [OCI descriptors](https://github.com/opencontainers/image-spec/blob/main/descriptor.md) | Describe a Merkle DAG whose links include content digest, media type, and byte size. | Another mature content-identity pattern; not an agent execution contract. |
| [Nix glossary](https://nix.dev/manual/nix/2.33/glossary) | Defines closure through reachability and distinguishes build dependencies from runtime dependencies. | Berry must explicitly select which edges belong in an artifact. |
| [Git objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects) and [bundles](https://git-scm.com/docs/git-bundle) | An object store and an exchange artifact have different roles; bundles can include prerequisites. | Content storage is distinct from a filesystem view and from exchange policy. Berry currently requires complete closure. |
| [Clang toolchain](https://clang.llvm.org/docs/Toolchain.html) and [GNU linker](https://sourceware.org/binutils/docs/ld/Overview.html) | Translation and linking are distinct stages. Clang documents fusing stages to avoid intermediate files. | Keep semantic boundaries without requiring separate services or persisted intermediate formats. |

Classical package and library comparisons are in [Terminology](TERMINOLOGY.md#what-classical-platforms-name).
They support distinguishing distribution, reuse, extension, and lifecycle.
They do not justify importing an OS vocabulary into Berry's user experience.

## The minimal mathematical model

Let `V` be immutable content and `E` the explicitly defined content-dependency
relation. For selected root `r`, define closure as the least fixed point:

```text
C0 = {r}
C(n+1) = Cn union {v | u in Cn and (u, v) in E}
C = union of Cn
bundle = encode(r, C)
```

On a finite graph this process reaches a fixed point. It establishes what the
artifact contains. It does not select a hash algorithm, byte encoding, database,
installation policy, or agent language. "Bundle is bytes of a closure" is a
sound foundation once the root, edge relation, and completeness rule are given.

For Berry's chosen Merkle DAG, an address identifies a canonical encoding of a
value, including its content links, under the hash's collision-resistance
assumption. Changing linked content changes the dependent content identities.
Canonicalization determines whether alternative spellings represent the same
value; hashing alone cannot establish semantic equality or author authenticity.

Keep the following relations distinct:

- Content dependency determines bundle closure and integrity.
- Calls describe possible execution flow. Recursion and mutual calls are valid.
- History references describe recorded causality and retained content.
- Grants describe permitted actions and are accepted by the receiving machine.

A composition can contain a finite table of routines whose calls use local
identifiers. Its content graph can remain acyclic while the call graph has
cycles. A history tip can root a history bundle without turning that bundle
into an installable agent or a snapshot of remote resources.

## What the two codebases demonstrate

The evidence map and four independent in-memory comparisons are recorded in
[Terminology](TERMINOLOGY.md#legacy-compiler-linker-and-build).

| Concern | Protected legacy | New implementation at audit time | Recommended direction |
| --- | --- | --- | --- |
| Content | Opaque byte payload and canonical edge table; `ByteStorage` dependency. | Immutable canonical JSON and explicit singleton references; in-process index. | Generic content model supporting bytes and links, with explicit storage ownership. |
| Build ownership | Source compiler emits a symbolic graph; generic linker finalizes addresses; build orchestrates. | Native `Compiler.build` combines source semantics, address resolution, and publication into temporary memory. | Separate the algorithms and dependencies; keep one public build path. |
| Recursive calls | Descriptor tool edges can induce a content cycle rejected by linking. | Routine names represent calls independently of content links. | Preserve logical call identities within an immutable composition. |
| Failed build | A linked dependency may remain after a later unresolved symbol fails. | Values publish after successful preparation of the compiled batch. | Validate first; atomically accept the resulting root and its dependencies. |
| Inline instructions | Including a body can pull in the included definition's unused callable requirements. | Body expansion does not inherit those requirements. | Content inclusion and callable dependency remain different operations. |
| Creation during execution | Build tool returns an address in running memory; the result can be invoked. | Startup loader returns bindings from a temporary imported graph. General live installation is not implemented in the inspected path. | Admit built content into the machine, then make accepted exports available. |

At audit time the source compiler was work in progress in the working tree.
Its presence did not establish a finished runtime installation or skill API.
The comparison is against the inspected files, not a claim that legacy is a
dependency or that its architecture is the new contract.

### The material gap

At audit time, assembly loading imported the bundle into temporary `Memory`,
read definitions, and returned fixed bindings. `Machine.value` read through
History, where the imported graph was not retained. A rendered definition address
therefore supplied no runtime lookup by itself. The implementation now adds
journaled admission and native installation, as specified in
[Bundles](BUNDLES.md#build-stages-and-installed-compositions). [Addressed content](CONTENT.md) now supplies the common read and native
interface presentation path. A separate skill activation primitive was rejected.

This missing admission boundary is independent of JSON versus binary encoding.
Changing the codec cannot make build results durably installed or callable.

## Selected architecture

### Content model, encoding, and persistence

Use a logical content model that can represent structured data, binary values,
and explicit links. Store canonical encodings under content addresses. Domain
readers validate routine, composition, history, interface, and data contracts
above that foundation. Graph traversal must not require a routine parser.

The IPLD distinction between data model and codec is a better reference here
than requiring every value to have the legacy `payload + edge table` layout.
Links embedded in a well-defined structured value already provide a graph.
A second independently supplied edge list would need another consistency law.
Do not add it merely to resemble the legacy representation.

Current JSON is usable, including for media represented as base64 in
[the implemented media contract](MEDIA.md). It is not evidence of missing media
support. The long-term limitation is requiring every content API and physical
storage operation to treat opaque binary content as ordinary JSON text.
An explicit binary value or blob contract should preserve bytes, addressing,
sharing, and admission limits without making callers invent encodings.

Physical persistence stays behind an adapter. An object table and the accepted
journal can share the existing SQLite database and transaction boundary. They
need not become separate databases, processes, or services. The content store
owns immutable bytes; History owns accepted changes and their order. Any index
of installed exports is derived from those accepted records, not a second
independent authority.

Retaining an unreferenced object for staging is different from accepting an
installation. The required guarantee is that rejected or incomplete content
cannot become a usable accepted root. Small in-memory builds can continue to
publish nothing on failure, as they do now. Large staging and garbage collection
are separate future requirements, not prerequisites for this step.

### Composition and machine configuration

A reusable composition declares entries or exports, content dependencies, and
external capability requirements. A machine configuration supplies concrete
model catalog selections, host components, credentials, grants, and limits.
Both can be immutable content, but they have different root contracts.

A startup root selects a composition and its entry. An installed agent uses the
receiving machine's catalog through the same binding contract as the assistant.
The build may retain explicit model requirements or preferences; loading must
validate them against the selected models. Structural compatibility does not
prove equivalent answer quality. Accepted execution records pin the effective
bindings needed for recovery, as the existing execution design requires.

The audit-time `assembly-v1` root combined startup configuration and native
definitions. It now references a separate `composition-v1` root. A reusable agent
can be installed without copying the author's complete machine assembly.

### Build and loading

```text
authored routines, instructions, assets, selected entries/exports
    -> compile: parse, resolve source scope, normalize native definitions
    -> link: resolve content dependencies and final addresses
    -> bundle: encode the selected closed content

bundle + receiving machine configuration
    -> validate content and root contract
    -> bind available resources and accept grants
    -> atomically record installation and retain its content
    -> activate capabilities or invoke an accepted entry
```

The compiler owns `{{inclusion}}`, `[[reference]]`, source diagnostics, and the
meaning of routine fields. Linking resolves the final content identities needed
by rendered references and graph edges. Rendering a name, description, and
address is a derived view of the same compiled definition. It must not become
a separate editable metadata record.

Build is the public operation used by startup preparation and by a development
agent. A linker can be a small pure procedure over pending content dependencies;
it does not need its own process, disk files, plugin registry, or public object
format. Keep resource binding out of content linking: resolving a content hash
does not choose a provider, obtain credentials, or grant permission.

Imported external harnesses retain their execution contracts behind adapters.
Their configuration, assets, and requirements can be bundle content without
pretending their private continuation state is a Berry native routine. This is
an extension boundary, not a request to implement external harness support now.

### Product terms

Keep **agent** for complete behavior, **routine** for a reusable native callable,
**skill** for discoverable guidance and activation, and **bundle** for encoded
content closure. Use **library** to describe reusable contents, **package** when
installation identity and distribution are the subject, and **plugin** for an
extension offered to a host agent through its extension contract.

These are roles, not mandatory nested containers. One bundle can carry a
package containing an agent and a library; its extension surface can be exposed
as a plugin. Ordinary data and history bundles need none of those roles.

## Alternatives and the wire-format decision

| Option | Assessment for Berry |
| --- | --- |
| Freeze current JSON-only memory and startup loader as the final abstraction | Small today, but does not supply independent binary content, durable installation, or reusable composition loading. Keep its proven laws, not its present scope as a permanent ceiling. |
| Restore the legacy foundation wholesale | Recovers generic bytes and build separation, but also brings descriptor coupling, hash-cycle restrictions, incremental publication, and a private binary relocation format. Reuse the lessons deliberately. |
| Make an AI plugin directory the universal machine representation | Useful at import and distribution boundaries. It does not establish graph integrity, native execution, or history acceptance. |
| Adopt the generic graph architecture described here | Recommended: supports the required content and execution roles while keeping machine policy above storage and below agents. |

Do not select a new byte format solely because binary sounds more fundamental.
The immediate recommendation is to retain the existing canonical v1 encoding
while separating owners and finishing graph admission. No measured bottleneck
or required CAR consumer was established in this review.

If binary content and cross-language exchange require replacing that encoding,
evaluate standard IPLD codecs and CAR before designing a private binary format.
The concrete candidate is DAG-CBOR for structured content, raw blocks for opaque
bytes, and a strict single-root, complete-closure CAR profile. Standard library
reuse and local operation do not imply adopting the entire IPFS network stack.
This candidate is not implemented or conformance-tested here.

That choice still needs bounded tests for canonical numbers and strings,
reserved link forms, rejection of malformed encodings, content identity,
admission limits, exact closure, and memory use on actual Berry payloads.
A standard encoding alone does not supply Berry's root contracts or atomic
acceptance. A wholesale conversion of existing history is outside this review.

## Order of work and completion witnesses

1. Make content ownership explicit: generic graph memory, encoding, persistence,
   and History's acceptance boundary. Keep one physical state file and the
   existing content representation while establishing those responsibilities.
2. Separate source compilation from content linking within one build path.
   Preserve scoped names, inclusion semantics, rendered metadata, recursion,
   deterministic output, and failure atomicity. Share the path with startup.
3. Retain an admitted composition graph in the running machine and record the
   accepted root. Verify that addresses returned by build can be read after
   restart and that rejected loading publishes no usable installation.
4. Define reusable composition exports and external requirements independently
   of the machine assembly. Bind catalog models and tools under explicit grants.
5. Add the bounded development journey: build, accept, invoke, revise, and invoke
   the new content while preserving already accepted executions. Discovery and
   skill activation build on that contract.
6. Introduce binary content through a demonstrated asset journey, selecting its
   encoding with the conformance tests above. Process management, federation,
   registries, updaters, and generalized garbage collection remain later work.

The acceptance matrix should include:

| Witness | Required observation |
| --- | --- |
| Shared instruction and binary asset | One addressed copy per distinct value; exact bytes survive export/import and restart. |
| Recursive agent and classifier | Logical recursive calls work under Control's bounds without cyclic content hashes. |
| Broken dependency or altered bytes | Admission fails before an installed entry becomes visible or callable. |
| Two receiving machines | The same composition binds independently to compatible catalogs and grants; content possession alone grants nothing. |
| Development agent builds an agent | The same build function supplies startup and in-machine creation; returned content and exports remain available after restart. |
| Replace an installed composition | Subsequent work can select the replacement; existing accepted work retains its pinned meaning or fails compatibility checks explicitly. |
| History and ordinary data | The common closure transport works without interpreting either root as an agent or starting work on import. |

Steps 1–6 are implemented with the existing canonical JSON encoding. Generic
memory and linking live in `machine/memory/`; source compilation and composition
build live in `routines/`; History owns durable graph acceptance; Installations
projects accepted roots and publishes validated bindings. A native development
agent uses build, install, start, and inspect Tools under explicit host grants.
Two immutable revisions coexist. The implementation retains existing v1 markers
and removes the superseded source reader and history-owned memory paths without
rewriting protected legacy or actual user history.

Step 6 now has a [packaged-resource journey](BUNDLES.md#packaged-resources): source
files and in-machine supplied bytes become explicit composition references;
model and JavaScript routines read them through the same scoped Tool. Tests cover
shared content, revision pinning, restart, independent receiving machines and
image result encoding through both model SDKs. The byte value is a canonical
base64 JSON string; a separate binary codec has not been justified by this
bounded journey. The addressed loading extension is verified separately in [Content](CONTENT.md).
Recursive classifier quality and broader integration remain separate work.

History growth was measured before changing transport. The common v1 bundle now
supports incremental export, bounded traversal, explicit archive allowances and
complete file publication. Restoration shares validated immutable values instead
of duplicating the imported graph. The [growth witness](STORAGE_PERFORMANCE.md#accumulated-history-and-archive-transport)
checks both 8 MiB and 80 MiB of accumulated inputs in fresh processes through
export, restoration and exact replay. History now retains graph metadata and
loads payloads on demand with a bounded cache; the same witness measures its
memory and IO tradeoff. Resident metadata, execution projections, hydrated
outcomes and materialized import remain scaling boundaries. Replay checkpoints
and incremental import are separate work, independent of the binary-asset journey.

The [packed-closure witness](STORAGE_PERFORMANCE.md#packed-closures-and-point-reads)
also measures many byte payloads accepted in one commit. Point reads now return
only the requested canonical value from the worker, eliminating repeated transfer
of the entire containing record. Its base64 data closure survives restart and
export byte-for-byte. The subsequent resource journey supplies native composition
declarations and callable reads. Activation and UI delivery remain separate.

## Verification boundaries

Local implementation claims were checked against source and the independent
comparisons documented in [Terminology](TERMINOLOGY.md#verification). Seven
existing storage/history tests passed. Four in-memory comparisons exercised
binary payloads, recursion, failed publication, and inclusion requirements.
Those checks establish the observed differences, not proposed-format performance
or future interoperability. No provider calls are needed for those checks.

At the research checkpoint, the full root `npm run check` passed both TypeScript checks, the
dependency checker, and all 259 tests. The initial sandboxed run failed; the
permitted host run completed successfully. Documentation links and whitespace
were checked separately. That checkpoint validated source compilation before
the installation work.

The subsequent implementation adds admission, installation, rebinding, revision,
authority and failure witnesses in [installation tests](../tests/installations.test.ts).
An isolated mutation that published bindings before durable acceptance failed
the failed-commit witness. A real provider completed two build/install/run
iterations; both installed entries ran again in separate processes, and history
restoration reproduced their records and bundle bytes. Exact evidence and scope
are in [Development](DEVELOPMENT.md#verification). These results establish this
native journey, not universal model quality or binary-format interoperability.
