# Building and running agents inside Berry

Date: 2026-09-26.
Status: native build, durable installation, bounded development requests,
installed-agent execution, and recovery are implemented. Compatible installed
agents can use the shared [Conversation UI](CLIENTS.md#agent-interfaces-product-direction).
Skill activation remains later work.

The [development agent](../bundles/development/main.md) knows the native source
format and uses ordinary Tools. Its behavior belongs in that bundle. The same
[build operation](../routines/build.ts) builds native content for startup and for
an agent-created composition. [Bundles](BUNDLES.md) owns graph admission;
[History](HISTORY.md) owns durability.

## Running the development journey

With an OpenRouter credential in the process environment or optional root
`.env`, the default [development assembly](../assemblies/development.yaml) selects
a configured generation model and a bounded allowance:

```sh
npm run cli -- develop /tmp/my-berry.sqlite 'Create an agent named summarize that summarizes supplied text, install it, and test it.'
```

The result includes the developer execution's recorded outcome and installation
roots with their exports. Run an exact installed export later with:

```sh
npm run cli -- run-installed /tmp/my-berry.sqlite sha256:INSTALLATION_DIGEST summarize 'Text to summarize'
```

`sha256:INSTALLATION_DIGEST` is a placeholder for the full returned installation
address. `--assembly <yaml>` or `--bundle <file>` can select another machine
configuration. The model catalog is supplied by that configuration, not embedded
in the created agent or restricted to the personal assistant.

Both commands use the same machine history, identity, installed content, and
Control. They require exclusive ownership of the state file; stop its existing
host before opening the same file from another process. This is not an RPC
command into a separately running server.

Each CLI development request is a bounded execution with recorded calls and
model context. This CLI command does not provide a continuing interactive chat.
A conversation-capable development agent uses the same Conversation UI contract
as any other compatible agent, independently of the assistant's continuing chat.
An agent may instead expose only a graphical UI. [Clients](CLIENTS.md#agent-interfaces-product-direction)
owns this general direction; development introduces no special chat mechanism.
The machine APIs and Tools can also be composed into another host explicitly.
The supplied developer remains a finite CLI composition. To expose any native
agent through Conversation UI, its entry declares `conversation: true` and
bidirectional ports under the existing [routine contract](TOOLS.md). The source
compiler and loader carry that declaration into its accepted export. Supporting
a custom graphical UI requires its own interface contract; conversation is optional.

## Tool contracts

| Tool | Accepted work | Result |
| --- | --- | --- |
| `build_agent` | `sources` with diagnostic `path` and Markdown `content`; optional `entry`, `exports`, and external `requirements`. | Retained composition root. No inference, installation, host file lookup, or execution occurs within the build operation. |
| `install_agent` | Retained composition root and optional permissions within the development grant. | Immutable installation root and callable exports. Models and required Tools bind on this machine. |
| `start_agent` | Installation root, exported entry, and optional text input. | A start receipt containing an execution ID. |
| `inspect_agent` | An execution ID created by `start_agent` under the permitted installation scope. | Current recorded outcome, or null while work is pending. |

The names use the established agent and Tool vocabulary; `build` follows
[the compiler/linker research](TERMINOLOGY.md). These are Berry APIs, not MCP
or Agent Plugins methods. Control validates arguments and schedules calls through
the same boundary as other Tools. The native routine submits complete model call
batches. Dependent operations use subsequent calls after prerequisites return.

`start_agent` is an explicitly privileged launch operation. It creates a new
bounded root execution and returns immediately. It does not wait while holding
a Tool slot, renew another execution's limits, or claim the new root is a child
routine call. Ordinary routine-to-routine calls still create attached children
and share their root's budgets. Independently started work has host-supplied
limits and remains subject to the machine's concurrency ceiling.

The start request identity derives from the accepted Tool call identity. Repeating
that same start call returns the existing execution, including after completion;
it cannot renew the deadline. A different call is a new launch. A lost result is
still uncertain until explicitly reconciled by existing mechanisms.

Control rotates eligible executions after dispatch. With a single machine slot,
a developer inspecting an outcome cannot indefinitely prevent the observed agent
from getting a slot.

## Authority and composition

[Development composition](../composition/development.ts) explicitly installs the
four development Tools after constructing the machine and before binding retained
installations. The native loader receives the actual configured resources; there
are no placeholder Tools or second runtime registries.

The developer can build and launch agents. Created agents receive only the
assembly's granted external Tools and model connections. The default development
host does not grant them the development Tools themselves. This keeps a bounded
creation request from recursively manufacturing independent launch authority.
The install and start Tools both check the installation's grants; knowing an
address is insufficient to launch an installation outside that scope.

A composition root contains native definitions, entries/exports, and external
Tool requirements. Model selections are part of routine definitions. It carries
no model connections, credentials, host implementations, or granted authority.
An installation separately records the receiver's effective targets, exports,
and grants. Two compatible machines may give the same composition different
installation identities through their different resource bindings.

Installed native binding IDs include their bound composition identity. Rebuilding
the same logical routine with changed content produces a distinct installed
binding. Existing executions and calls keep the prior identities. Both revisions
can remain callable under their own installation roots; there is no mutable
`latest` alias or automatic replacement of accepted work.

Native composition currently combines local routines with external Tools.
Cross-installation imports of native routines, arbitrary packaged host code,
and external harness loading need their own contracts; ordinary source libraries
can already be combined in one build and selected through explicit exports.
Instruction-only exports can be retained and inspected without invocation.

## Persistence and reopening

The installer validates the complete graph, root contract, resource requirements,
and proposed bindings before writing. One `content.added` journal commit accepts
the installation root and new dependencies. Live bindings publish after the
durable acknowledgement. Failure publishes none; a lost acknowledgement stops
the live machine, and reopening reconstructs whichever root actually committed.

Startup construction rebuilds the installation projection from admitted roots.
The native loader rebinds resources and compares the result with recorded target
identities before the machine becomes available. It refuses changed or missing
resources. There is no compatibility reader or silent rewriting of user state.

Opening a development history for execution requires the same development
capabilities and compatible grants; `develop` and `run-installed` supply them.
A plain host that does not configure those capabilities can still inspect or
export the history without dispatching work, but cannot resume the developer.
Whole-history export and restoration retain admitted compositions and installation
records. A standalone composition export leaves receiver grants and installed
bindings behind.

## Verification

After implementation, `npm run check` passed both TypeScript checks, the
architecture checker (86 source files, no cycles), and all 268 tests. This
validates the source tree; a new packaged desktop delivery was not built here.

[Installation tests](../tests/installations.test.ts) cover closed admission,
idempotence, persistent lookup and rebinding, revisions, scoped call identities,
denied authority, failure before and after durable acceptance, different receiving
catalogs, ordinary data roots, and a native model-tool-call development journey.
That journey runs with machine concurrency one and verifies the created agent's
outcome. Its model is controlled.

An isolated mutation moved live binding publication before journal acceptance.
The failed-commit witness rejected the mutation because a binding leaked despite
the failed installation. The repository retains publication after acknowledgement.
Actual provider evidence is reported separately from controlled tests.

On 2026-09-26, the CLI development agent used the configured OpenRouter Haiku
connection to create `marker`, build/install/start/inspect it, then repeat with
changed instructions. Independent journal inspection found exactly those eight
development Tool calls and two worker outcomes: `FOUNDATION_ONE` and
`FOUNDATION_TWO`, with distinct installation and target identities. Each revision
ran again through `run-installed` in a separate process and returned its original
answer. Whole-history restoration retained all five executions and three
installations; exporting the restored history produced identical bundle bytes.
Reopening the same temporary history with a changed model binding or revoked
grants failed without changing its revision or issuing any provider request.
Local artifacts are in `/tmp/berry-development-live-Nps8sA/`. This is evidence for
that bounded native creation journey, not general agent quality. Shared
Conversation UI has separate acceptance under [Clients](CLIENTS.md).
