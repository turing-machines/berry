# Machine assembly and startup

Status: YAML-to-bundle build, common bundle loading, CLI and server composition implemented.
Updated: 2026-09-26.

An assembly selects the resources of a machine and its startup entry. Agent
behavior stays in native routines and code. The host supplies installed code
bindings, credentials, transport, clock and physical storage. YAML is data and
cannot import code, construct arbitrary classes or grant a capability the host
does not supply.

Startup uses the common [bundle contract](BUNDLES.md#implemented-memory-and-bundle-contract).
`buildAssembly` reads source into a closed graph; `loadBundle` admits those bytes
and binds receiver resources. `loadAssembly` composes these two operations, so
source startup and artifact startup cannot drift into separate implementations.
The built assembly root owns the startup `entry` and references a reusable
composition root. Durable native installation is implemented through the
[same build mechanism](DEVELOPMENT.md); skill activation and longer-lived resource
ownership remain subsequent work under [Bundles](BUNDLES.md) and [Resources](RESOURCES.md).

## Vocabulary

Assembly, component, routine, entry, permissions and limits retain their existing
Berry meanings. Google's [ADK Agent Config](https://adk.dev/agents/config/)
uses "name", "model" and "instruction" in YAML; [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
uses "tools/list" and "tools/call". These sources were checked on 2026-09-25.
They establish vocabulary, not compatibility with either configuration format.
Berry keeps machine resource selection separate from instructions and tool-call
flow. The existing model catalog and port declarations keep their formats.

## Minimal declaration

```yaml
models:
  catalog: models.yaml
  connections: [openrouter-haiku-stream]
components: [word-count]
routines: [../bundles/text/report.md]
entry: language-report
permissions: [word-count, openrouter-haiku-stream]
limits:
  calls: 8
  steps: 16
  concurrency: 4
  timeout: 60000
```

- `models` is optional. It names a catalog file and the exact enabled connection
  IDs. Selected connections require credentials; unselected connections cannot
  become eligible merely because another key is present. Catalog preference
  applies within the selection. Selected but unavailable connections fail.
- `components` lists installed code binding IDs, including code steps and Tools.
  It is optional and defaults to an empty list. Implementations and versions come
  from explicit host dependencies, never YAML import paths.
- `routines` lists files or recursive Markdown directories in the existing native format.
  It is optional and defaults to an empty list. Sources are loaded and composed
  before opening runtime storage. Duplicate names are errors.
  Model and portable JavaScript routines use the same build/load path. Opaque
  host steps can coexist but still require explicit host dependency composition.
- `imports` optionally selects public callable exports from composition bundle
  files: `[{name: validate, bundle: ./checks.bundle, export: check}]`. Paths are
  relative to the assembly file. The build embeds each pinned content closure;
  the source and dependency files are unnecessary when loading built bytes.
  Imported scopes are independent of startup names. Their derived internal
  bindings do not grant additional host Tools or model connections.
- `exports` optionally selects additional source definitions to retain beyond
  those reachable from the entry. It can expose callable routines or reusable
  instructions. Native entries used by opaque host code must be selected here.
  Callable exports are also exposed by the server's common Agents projection;
  `conversation: true` determines whether the shared client can open them.
- `resources` optionally packages explicit read-only files:
  `[{uri: 'file:///table.json', mimeType: application/json, path: ./table.json}]`.
  Paths resolve relative to the assembly file and are read only during build.
  The bundle retains bytes and metadata, not physical paths. Native routines
  declare `tools: [read_resource]`; the loader supplies that scoped Tool and its
  dependency grant. It does not belong in external `components` or `permissions`.
  See [packaged resources](BUNDLES.md#packaged-resources).
- `entry` names one configured step: code or a native routine. A finite Tool
  cannot serve as the startup entry.
- `permissions` is the explicit ceiling of callable binding IDs granted by this
  assembly. Installation and permission are separate. Native dependency checks
  and child narrowing remain in routine composition. A native startup receives
  its computed dependency subset, including imported child dependencies; an
  opaque host-code startup receives this explicit list.
- `limits` is required. Calls may be zero; steps, concurrency and timeout must
  be positive safe integers. Timeout is in milliseconds and becomes an absolute
  recorded deadline only when starting a new execution. Concurrency bounds both
  the machine's external work and each new root. Call and step allowances are
  shared within each root tree, not cumulative machine-lifetime budgets.
- `startup: true` opts into host startup of the declared entry with absent input;
  the entry must accept that input. Omit the field for explicit starts only.
  Composition reuses an unexpired unfinished startup root with its recorded
  limits. When none remains, host startup creates a fresh execution. Its receipt
  uses `startup:<revision>` in the existing history, with no separate state pointer.

Relative catalog and routine paths resolve against the assembly file, independent
of the working directory. Unknown fields, duplicate keys or IDs, YAML aliases,
unavailable components, denied native dependencies and incompatible selections fail
before opening runtime storage or dispatching a model request.

The assembly does not duplicate port definitions. Selecting a component installs
its declared port directions and bounds through the existing Binding and Target.
For example, selecting the streaming generation connection installs its
output-only port. Runtime endpoint IDs remain execution/call IDs. Native generation
routines can declare their own input/output port in frontmatter. Their output
publishes commentary between steps for request connections and forwards primary
model fragments for streaming connections. Other child output requires explicit
forwarding in code. Connecting terminal or network transports is a separate host responsibility; this version
does not introduce port aliases or a routing language.

## Construction, startup and reopening

1. Build the assembly, selected catalog and routine sources into a bundle, or
   supply already built bytes. Building requires neither credentials nor inference.
2. Import and validate the root closure. Resolve installed components, credentials,
   models and native dependencies into existing bindings. The loader does not
   read the original source files.
3. Open the host-supplied state file and construct the ordinary Machine. Rebuild
   accepted installations from History and validate their recorded resource
   bindings with the configured native loader.
4. Before running, check active recorded executions and outstanding calls against
   the supplied bindings and permission ceiling. Reject incompatibility without
   changing history or dispatching anything. Compare full Target identities,
   including version, definition and declared ports. Check recorded permissions
   are still available and granted.
5. Admit the built assembly graph through the machine's journal. Repeating the
   same admission is a no-op. Compiled content is then available by address after
   restart. This creates neither an execution nor an inference request.
6. `run` starts a new root with the entry, argument and current limits. `resume`
   continues a named recorded execution without creating another root or resetting
   its deadline, consumed budget or permissions. The server calls `startAssembly`
   after preflight for declarations with `startup: true`; inspection and ordinary
   history opening never starts an agent.

The CLI exposes `build <assembly.yaml> <bundle>` and `run <history> --bundle
<bundle>`, with optional text before the options. `--assembly` and `--bundle`
are mutually exclusive. The server accepts `npm start -- <history> --bundle
<bundle>`; its workspace defaults to the host working directory. Bundle files
do not contain keys, physical source paths, user history, or host implementations.
Native instructions and selected model declarations are included. Missing host
components and credentials fail during binding. For assemblies without
machine-bound capabilities, binding precedes opening history. If development
Tools are selected, `openAssembly` constructs them with the actual Machine,
binds the native composition, then rebinds retained installations. Failure closes
storage without admitting the startup content or dispatching work; a new state
file may already contain its machine identity. Build validates syntax and
definitions; installation compatibility and grants are validated at load time.

Completed executions remain inspectable without their original implementations
or provider credentials. Inspection and cancellation need only the state file.
Unfinished work requires compatible bindings; changing YAML is not a migration.
The existing Control checks remain authoritative during execution. A connection
or code version is the host author's identity claim, not a proof of unchanged
code or account. Uncalled future Tools in code programs are not version-pinned
by this preflight; native composition already pins its declared dependencies.

Machine identity continues to come from its history, not the assembly name or
file path. The built assembly root and its content are retained through a
`content.added` record; the source YAML and physical paths are absent. Accepted
execution targets, grants and limits keep the existing recording contract.
The [local server](SERVER.md) uses this same assembly and active-binding preflight.
Its entrypoint is `composition/serve.ts`, launched by `npm start`; the default
assembly is the [personal assistant](ASSISTANT.md). It exposes the startup
execution ID and resumes accepted roots. Additional HTTP starts require explicit
request IDs. Persistent full configuration revisions,
hot reconfiguration, remote hosting and federation are later work.

Startup native routines retain declared IDs for the existing continuation
contract. Dynamically installed native IDs include their bound composition
address. Multiple revisions can therefore coexist without changing an accepted
execution's target. Installation binds models from the same selected catalog;
it does not import the creator's credentials or machine assembly.

Desktop explicitly enables conversation replacement when installing an updated
application. Changed resumable startup and exported conversations are cancelled
before execution, including their outstanding descendants. Their terminal tips remain;
opening the application does not infer, create a successor or renew allowances.
The next explicit message requests a continuation with the host's current grants.
The native routine checks the retained interface and compiles the context with
the selected model before accepting continuation. Changing model or settings
does not rewrite accepted work; incompatible context, including unsupported
provider reasoning, rejects continuation before admission. Other active assembly
roots retain the strict preflight rule. The general server and CLI do not implicitly opt into
conversation replacement.

Installed compositions have a separate compatibility boundary. Their immutable
roots remain in History while their current availability is observed by
Installations. An unavailable installed root and its descendants do not prevent
startup of an otherwise compatible assembly. Control terminates that incompatible
work before dispatch, without substituting resources or releasing unresolved
external attempts. Newly supplied startup components and active assembly work
still undergo the full preflight. See [Development](DEVELOPMENT.md#persistence-and-reopening).

## CLI and acceptance

`--assembly <yaml-path>` is the single CLI assembly selector. It replaces the
old independent routine, entry and catalog flags. The default assembly is the
supplied code word-count report. State paths and keys remain host inputs.
`run-installed` defaults to `assemblies/development.yaml`, which selects the same
developer routine and capabilities used by the graphical journey. Development
itself is available in the running client's Agents view; it does not invoke the
CLI. [Development](DEVELOPMENT.md) specifies that journey.

Acceptance requires two assemblies using the same implementation, strict failure
before runtime state creation, exact model selection, real port preservation,
native dependency narrowing and continuation across processes. A changed active
assembly binding or narrowed assembly permission ceiling must refuse reopening for execution while
leaving history available for inspection and cancellation. Live model checks
remain separate from deterministic lifecycle witnesses.

## Verified implementation

The [loader](../composition/assembly.ts) prepares existing bindings; the
[composition root](../composition/compose.ts) constructs the ordinary machine.
It shares Bindings and installation ownership with ordinary execution. History
retains admitted content; native continuation and port contracts remain unchanged.
The [assembly witnesses](../tests/assembly.test.ts) cover strict loading before
state creation, exact model selection, absent credentials, relative paths,
mixed code/native installations, port preservation, changed active targets and
grants, and unchanged recorded limits on resume. The CLI composition witness
uses both real SDKs against a local HTTP executor across separate processes.

An isolated mutation disabled the active-target comparison. The corresponding
witness failed with a missing expected exception. The copy and failure report
are at `/tmp/berry-assembly-mutation-5eXH2G/witness.txt`; repository code was not
changed by that mutation.

Three actual CLI assemblies passed on 2026-09-25: `text.yaml`, `stream.yaml`
and `classify.yaml`. The first two returned `Words: 4`; Jev returned validated
answers for problem, topic and urgency. They made three model calls and two
local Tool calls. Streamed output was retained. Each result was reopened through
the CLI; independent SQLite reads found identical commits before and after
resume, unique dispatch/completion IDs and no extra calls. Reports and histories
are at `/tmp/berry-assemblies-live-3cNWPa/`. This is integration evidence for these
inputs, not broad model-quality evidence.

At completion of the assembly stage, `npm run check` passed 141 tests; the dependency checker covered 40 source
files with inward dependencies and no cycles. Local documentation links and
whitespace were checked separately.

## Local workspace resources

The host's `--workspace <directory>` option installs versioned file Tools and
finite command execution for an assembly to select. [workspace.yaml](../assemblies/workspace.yaml)
uses the ordinary native routine and Tool boundaries. The physical root and
process environment are host resources, separate from the assembly's behavior.
Missing installation fails loading before opening state. State storage stays
outside the workspace. Changed physical resources change binding versions.

Installed components expose bindings, an owned JavaScript runtime and async
cleanup. Hosts explicitly pass that runtime to `loadAssembly` or `loadBundle`;
loading never constructs a hidden runtime. The development loader uses the
same supplied runtime. Model-only hosts may omit it. The CLI closes the
machine, then joins adapter cleanup, including process groups. Commands use an
explicit minimal environment and common output ports; their limits and failure
semantics are in [Workspace](WORKSPACE.md). Inspection and cancellation still
require neither installation nor provider access.
