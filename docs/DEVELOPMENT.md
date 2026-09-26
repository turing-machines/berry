# Building and running agents inside Berry

Date: 2026-09-26.
Status: native build, durable installation, conversational development,
installed-agent execution, and recovery are implemented. Compatible installed
agents can use the shared [Conversation UI](CLIENTS.md#agent-interfaces-product-direction).
[Addressed content](CONTENT.md) uses the same installed library path.

The [development agent](../bundles/development/main.md) knows the native source
format and uses ordinary Tools. Its behavior belongs in that bundle. The same
[build operation](../routines/build.ts) builds native content for startup and for
an agent-created composition. [Bundles](BUNDLES.md) owns graph admission;
[History](HISTORY.md) owns durability.

## Running the development journey

The default [assistant assembly](../assemblies/assistant.yaml) includes and exports
the developer alongside the personal assistant. In the running graphical client:

1. Open **Agents**, then **developer**.
2. Ask it to create, install, and test an agent. For example: "Create a
   conversational agent that calls JavaScript to uppercase my text, and test it."
3. Open **Agents** again and select the new agent. Its conversation is independent
   of both the developer's test execution and the assistant's chat.
4. Return to the developer to request a change. It builds and tests another
   installation; the earlier revision remains available.

All operations run through the existing server and Machine. No CLI process or
second storage owner participates. The startup bundle contains the developer's
instructions; opening it creates only an idle conversation. Work starts on user
input and remains bounded by the assembly's grants and execution limits. The
same shared Conversation UI retains each agent's messages, draft, and continuation
after switching and restart. No developer-specific screen or route is needed.

The model catalog belongs to the machine configuration, not to the assistant or
the created agent. The developer, summary routine, and newly built text agents
select `openrouter-deepseek-flash` (`deepseek/deepseek-v4-flash`) in the default
assembly. The assistant's streaming image-capable selection remains separate:
DeepSeek V4 Flash's [catalog entry](https://openrouter.ai/deepseek/deepseek-v4-flash)
advertises text input and output. Development Tools receive the actual Machine before native
binding and installation recovery. The standalone
[development assembly](../assemblies/development.yaml) selects the same developer
routine as its entry; it does not define another implementation or prompt wrapper.

To open a created native agent through Conversation UI, declare
`conversation: true` and bidirectional ports under the existing
[routine contract](TOOLS.md). The compiler and loader carry that declaration
into its accepted export. Supporting a custom graphical UI requires its own
interface contract; conversation is optional. [Clients](CLIENTS.md#agent-interfaces-product-direction)
owns this general interaction mechanism.

## Tool contracts

| Tool | Accepted work | Result |
| --- | --- | --- |
| `build_agent` | `sources` with diagnostic `path` and Markdown `content`; optional `entry`, `exports`, external `requirements`, `imports` selecting accepted library installations, and `resources` with URI, MIME and base64 bytes. | Retained composition root. No inference, installation, host file lookup, or execution occurs within the build operation. |
| `install_agent` | Retained composition root and optional permissions within the development grant. | Immutable installation root, callable exports, and public definition addresses in `content`. Models and required Tools bind on this machine. |
| `start_agent` | Installation root, exported entry, and optional text input. | A start receipt containing an execution ID. |
| `inspect_agent` | An execution ID created by `start_agent` under the permitted installation scope. | Recorded outcome, `waitingInput`, and the latest root output message when present. A conversation's `response.completed` is inspectable while its execution remains open. |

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

[Assembly composition](../composition/assembly.ts) constructs selected development
Tools with the actual machine before binding native routines and retained
installations. The native loader receives the actual configured resources; there
are no placeholder Tools or second runtime registries. The assembly declares
sources, exports, and permissions; host construction does not load a developer
source by a hardcoded path or create a hidden installation.

The developer can build and launch agents. Created agents receive only the
assembly's granted external Tools and model connections. Created agents do not
receive the development Tools themselves. This keeps a bounded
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

Native composition combines local and imported model or JavaScript routines with
external Tools. To import an installed library, pass:

```json
{"imports":[{"name":"validate","root":"sha256:INSTALLATION_DIGEST","export":"check"}]}
```

The digest stands for the actual installation root returned by `install_agent`.
The caller declares `tools: [validate]` for a callable export. For a public
instruction or callable export, `[[validate]]` renders its metadata and address;
a generation routine declaring `tools: [load]` can read it and use its
already-granted interfaces. Private definitions cannot
be imported directly. The build tool checks the library installation against
its development grant and embeds the referenced composition closure, without
foreign installation permissions. The resulting bundle pins content and can bind
to another receiving machine's resources. Metadata references resolve local definitions and public import aliases.
Instruction inclusion still resolves source definitions in the local build.

`language: javascript` selects a code body exporting `function step(input)`;
it replaces the model/instruction implementation, retaining the same callable
definition, tools, ports and execution rules. See the complete
[code contract](TOOLS.md#portable-javascript-routines). Mixed compositions need
no host-source registration. Other runtimes, direct Node/npm imports, custom
graphical interfaces and external harness loading remain separate contracts.
Instruction-only exports remain non-callable content; [Content](CONTENT.md) owns
addressed reads, optional tool interfaces, retained references and their lifetime.

## Example: packaged data

[The resource agent](../bundles/resources/main.md) reads a bundled table through
`read_resource` and calculates `{items: 2, total: 15}` in JavaScript. Its
[assembly](../assemblies/resources.yaml) explicitly selects the JSON file:

```yaml
resources:
  - uri: file:///table.json
    mimeType: application/json
    path: ../bundles/resources/table.json
```

Run it without a model or credentials, or build a portable startup bundle:

```sh
npm run cli -- run /tmp/berry-resources.sqlite --assembly assemblies/resources.yaml
npm run cli -- build assemblies/resources.yaml /tmp/berry-resources.bundle
npm run cli -- run /tmp/berry-resources-built.sqlite --bundle /tmp/berry-resources.bundle
```

For creation inside the machine, `build_agent` accepts the same file as
`resources: [{uri, mimeType, blob}]` where `blob` is canonical base64. A routine
declares `tools: [read_resource]`, then calls
`{uri: 'file:///table.json', encoding: 'utf8'}` and reads `content.parts[0].text`.
For images and other media, omit `encoding` to receive ordinary media parts.
`read_resource` is derived from packaged content, not an external requirement.
An imported library reads its own files through the same scoped operation.
[Bundles](BUNDLES.md#packaged-resources) owns the precise contract and limits.

## Example: model results through body code

The [revision composition](../bundles/revision/main.md) contains four ordinary
routine sources. Its code entry calls [generator](../bundles/revision/generator.md),
[classify](../bundles/revision/classify.md),
[prepare_revision](../bundles/revision/prepare_revision.md), then generator again.
The generator returns text; the classifier returns a structured assessment;
the preparation code converts it into the next generator's object argument.
The frontmatter declares input/output schemas, while the body holds either
model instructions or JavaScript. Invocation validates the argument, and a
successful return validates the result, through the common callable boundary.

Run the supplied [assembly](../assemblies/revision.yaml), with an OpenRouter key
in the environment or root `.env`:

```sh
npm run cli -- run /tmp/berry-revision.sqlite 'Give two practical tips for planning a weekly menu.' --assembly assemblies/revision.yaml
```

For example, inside an explicitly constructed host using the configured native
loader, build and install those sources with:

```typescript
const sources = ['main', 'generator', 'classify', 'prepare_revision'].map(name => ({
  path: `${name}.md`,
  content: readFileSync(`bundles/revision/${name}.md`, 'utf8'),
}))
const bytes = buildComposition(sources, 'revise', ['prepare_revision'])
const root = await machine.install(bytes, grants)
const execution = await machine.startInstalled(root, 'revise', 'Plan a weekly menu.', limits)
const result = await machine.run(execution)
```

Here `grants` and `limits` are that host's configured authority and bounded
execution allowance. `prepare_revision` is also an exported entry of the same
installation. Starting it through `Machine.startInstalled` accepts an object
with `request`, `draft`, and `quality: {choice: 'ready' | 'revise'}` and returns
the prepared object without inference. Calling it from another routine uses
the same schema and implementation. The current `start_agent` development Tool
and CLI positional argument still expose text input; general machine starts
and routine calls accept values according to the selected entry's schema.

## Persistence and reopening

The installer validates the complete graph, root contract, resource requirements,
and proposed bindings before writing. One `content.added` journal commit accepts
the installation root and new dependencies. Live bindings publish after the
durable acknowledgement. Failure publishes none; a lost acknowledgement stops
the live machine, and reopening reconstructs whichever root actually committed.

Startup construction rebuilds the installation projection from admitted roots.
The native loader rebinds resources and compares the result with recorded target
identities before publishing each installation's bindings. Missing or changed
Tools/models, withdrawn grants, unavailable JavaScript, and incompatible resource
selection make that installation unavailable with a reason. Other compatible
installations still publish. No partial binding from the unavailable installation
is published. These observations are recomputed from accepted roots and current
resources; they are not a second persistent registry and do not rewrite history.
Unexpected loader failures and invalid installation records still fail loading.

Unavailable exports remain discoverable and cannot start or resume through the
installed-agent API. Control terminates incompatible unfinished executions before
dispatch; it does not substitute another target or resume them automatically.
Unresolved external attempts keep their accounting until observed or explicitly
[reconciled by the owner](TOOLS.md#recorded-events-and-outcomes). Restoring the
original resources on a later load makes the same installation available for new
explicit work. There is no compatibility reader or silent migration of user state.

Executing a retained developer requires its development capabilities and
compatible grants in the selected assembly.
A plain host that does not configure those capabilities can still inspect or
export the history without dispatching work, but cannot resume the developer.
Whole-history export and restoration retain admitted compositions and installation
records. A standalone composition export leaves receiver grants and installed
bindings behind.

## Verification

For the conversational development journey, `npm run check` passed both
TypeScript projects, the dependency checker (102 source files, no cycles), and
all 348 tests on 2026-09-26. The
[shared-client witness](../tests/development-ui.test.ts) uses the shipped startup
bundle, actual development Tools, SQLite, JavaScript worker, SDK, HTTP server,
and Conversation client with controlled inference. It creates and tests a mixed
model/code agent, opens it independently, revises it, confirms the first revision
still executes its original code, and reopens the same built bundle and history.
Messages, per-agent drafts and conversation identities survive, with identical
exported history bytes and no inference on reopen. This establishes that path;
it does not establish real-model authoring quality.

Update witnesses cover both the startup conversation and exported conversations:
an application replacement records cancellation of old work and retains its
terminal tip without inference or a new allowance. An explicitly granted
continuation can change models when the new adapter can compile its context;
unsupported retained reasoning rejects before admission. Both witnesses failed
against the prior implementation and passed after correction. The full check
log is `/tmp/berry-development-final-check.log`; the focused failure and passing
logs are `/tmp/berry-conversation-update-red.log` and
`/tmp/berry-conversation-update-green.log`.

Installed Windows acceptance then passed through the shared UI using
`deepseek/deepseek-v4-flash` for all 21 model requests, with the dispatched
arguments and returned model metadata checked. The developer created a
conversation agent whose model calls a JavaScript uppercase/prefix routine,
built and installed it, started a trial, and inspected `FIRST: TRIAL`. Opening
the agent through Agents returned `FIRST: HELLO WORLD`. A second installation
changed the prefix and returned `SECOND: TRIAL` and `SECOND: ANOTHER NOTE`.
Both revisions remained listed after restarting the installed application;
the machine identity, history revision, developer conversation, and unsent
draft were unchanged, without additional inference. No renderer errors were
reported. This is one bounded authoring scenario, not a general quality claim.

The [acceptance script](../clients/app/scripts/development-live.mjs) uses an
isolated profile and one dynamically allocated backend port retained across
restart, matching the normal host's stable endpoint. A prior attempt changed
ports during restart and correctly did not recover endpoint-scoped client
preferences; endpoint migration is not covered by this acceptance. Evidence:
`C:\Users\LEGION\AppData\Local\Temp\berry-development-live-6ahYML\report.json`,
with screenshots in that directory. The complete Windows package was deployed
to `C:\Berry`; independent hashes matched the built renderer and changed host
sources, and the removed CLI-specific source files were absent.
After the conversation-update correction, another complete build was deployed
and the existing user profile opened from its retained SQLite history. Both
assistant and developer were available; their old conversation tips remained
cancelled, and observation left the journal revision unchanged. No profile
reset was used. The local check is `/tmp/berry-user-profile-update.json`.

After the packaged-resource extension, `npm run check` passed both TypeScript
checks, the architecture checker (101 source files, no cycles), and all 335 tests.
[Resource tests](../tests/resources.test.ts) exercise builds, code execution,
URI scope, malformed content, revisions, imported libraries, restart, transfer,
development Tools and SDK image encoding. Existing unavailable-installation
witnesses still pass after content-derived Tool rebinding.

On 2026-09-26, independent CLI processes ran the resource report from assembly
source, from a built bundle, and from restored history; each returned
`{items: 2, total: 15}`. A live OpenRouter Haiku 4.5 prompt entry made two model
calls around one `read_resource` call. The recorded result contained the exact
packaged 32×32 PNG bytes, and the model identified its red color. It answered
with a sentence instead of the requested single word, so strict output-format
compliance did not pass. Reopening and whole-history restoration preserved the
result and identical exported bytes without another inference. Artifacts are in
`/tmp/berry-resources-live-xqFVUn/`; the independent verification log is
`/tmp/berry-resources-verified.log`. This establishes this resource path, not
general vision quality, large-file streaming or graphical interface delivery.

After the imports and code-body extension, `npm run check` passed both TypeScript
checks, the architecture checker (91 source files, no cycles), and all 295 tests. This
validates the source tree; a new packaged desktop delivery was not built here.

[Code routine tests](../tests/code-routines.test.ts) exercise the complete revision
composition with controlled generation and classification, both assessment
branches, structured input/output validation, and the same code definition as
entry and child. [Import tests](../tests/composition-imports.test.ts) cover public
exports, nested and diamond dependencies, receiver grants, revisions, transferred
bundles, and startup without source files. [Worker tests](../tests/javascript.test.ts)
and [asynchronous step tests](../tests/async-step.test.ts) cover bounded computation,
server responsiveness, cancellation and stale-proposal rejection.

On 2026-09-26, `npm run test:imports` passed against OpenRouter Haiku and Jev
with exactly eight provider requests. A model agent called the same imported
classifier-backed export twice in one batch and returned `DONE,PENDING`; a code
agent reused it and returned `DONE`. The revision composition then completed
generation → classification → code preparation → generation. Its standalone code
export reproduced the child's object result without inference. The live assessment
selected `ready`; both `ready` and `revise` are covered by controlled tests.
SQLite reopening and whole-history restoration produced identical bundle bytes.
Temporary receipts, composition bundles and history are in
`/tmp/berry-imports-live-su9eiy/`. This verifies that bounded interaction and
recording path, not general answer quality or arbitrary host-code execution.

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

Before the UI journey replaced the dedicated CLI command, on 2026-09-26 the
CLI development agent used the configured OpenRouter Haiku
connection to create `marker`, build/install/start/inspect it, then repeat with
changed instructions. Independent journal inspection found exactly those eight
development Tool calls and two worker outcomes: `FOUNDATION_ONE` and
`FOUNDATION_TWO`, with distinct installation and target identities. Each revision
ran again through `run-installed` in a separate process and returned its original
answer. Whole-history restoration retained all five executions and three
installations; exporting the restored history produced identical bundle bytes.
Current per-installation availability, including changed resources and withdrawn
grants without inference or history rewriting, is covered by the controlled
[installation witnesses](../tests/installations.test.ts).
Local artifacts are in `/tmp/berry-development-live-Nps8sA/`. This is evidence for
that bounded native creation journey, not general agent quality. Shared
Conversation UI has separate acceptance under [Clients](CLIENTS.md).
