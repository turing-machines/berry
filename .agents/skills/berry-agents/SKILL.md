---
name: berry-agents
description: Author, compile, run, inspect, and iterate Berry native agents and libraries on a running language machine. Use for testing compositions from Codex, including model/code routines and apps with UI or processes.
---

# Berry agents

Work from the Berry repository root. The CLI and desktop are clients of the same
machine. A build produces immutable content; preparation binds resources and
grants; invocation starts work; installation selects content in the environment.
An explicitly selected preparation exposes the public agents declared by its package.
Only the host owns the open history file. No development-specific machine,
execution type, test registry, or direct SQLite editing is needed.

## Choose the machine

Use the user's supplied machine only to deliver the requested verified result.
Authoring evaluations and UI smoke journeys run in a separate machine with its
own history, State, workspace and client profile, containing only the resources
needed by the scenario. Never use or restart the user's existing machine as a
test fixture. `BERRY_MACHINE_URL` and `BERRY_SERVER_TOKEN` connect the CLI. Never
print the token or put it in source, command arguments, authored application code,
or a model prompt.

For an isolated run, choose an empty state path outside a disposable workspace.
The same ordinary host starts either environment:

```sh
npm start -- /path/to/state.sqlite /path/to/assembly.yaml /path/to/workspace
```

Wait for the JSON readiness line. Set the returned URL as `BERRY_MACHINE_URL`.
`BERRY_SERVER_PORT=0` chooses an available port. Use an existing secret token or
generate a random one in the host/client environment. Stop this host with SIGTERM;
reopen with the same state and compatible configuration to retain work.

`assemblies/machine.yaml` starts without an agent or inference and provides code,
word-count and State operations. For models or process/UI capabilities, select
needed catalog connections and components in an assembly, with explicit grants.
`assemblies/agent-builder.yaml` shows the available authoring composition and its
resources. Do not grant its whole list just because an example uses it. Selected
provider connections need credentials in the host environment.

Inspect `npm run cli -- info` and `npm run cli -- targets` before choosing Tools.
For supported model descriptors/settings, consult the selected assembly and
the installed provider's descriptions (`components/openrouter/models.yaml` or
`components/anthropic/models.yaml` for shipped providers). Preparation is the authoritative compatibility check.
A retained old preparation keeps its accepted bindings and grants.

## Author and build

Read `native/definition.ts` and `native/links.ts` when the required construct is
unclear. Detailed machine-independent authoring guidance and actual examples live
in `bundles/authoring/guides/`, `bundles/revision/`, `bundles/support/`, and
`examples/echo/`. `docs/NATIVE_FORMAT.md` is useful if present. The receiving native implementation
can render `{{env.native.format}}` and `{{env.machine.tools}}` alongside the model
catalog. These are explicit preparation snapshots, not runtime variables or grants.
Read the supported schema profile before authoring: default, minLength and
maxLength are currently unsupported. A routine output schema already requires
structured output; do not add model.select.structured_output. Complete checked
examples live in `bundles/authoring/guides/native_examples.md`. Keep model policy
in compositions; do not modify Control to express a particular workflow.

Use expanded YAML frontmatter with two-space indentation. Each source declares
its full logical `name`; directories never assign or prefix that name. Use
qualified names for related sources, such as `patterns.react`. Name the file
after the final segment, conventionally `patterns/react.md` for that example.
This layout is an authoring convention: moving a Markdown file does not rename
its definition. Use full names across namespaces and short names for siblings
in the same namespace. The common resolver handles `!ref`, `[[name]]`, `{{name}}`,
`tools`, `next`, configuration and summary connections. Manifest `entry` and
`exports` select declared names; imported aliases are explicitly declared.
File paths for manifests, resources and static JavaScript imports retain their
own contracts. They do not create native source namespaces.

A model routine declares `model` and puts instructions in its body.
A code routine declares `language: javascript`
and puts an ECMAScript module directly in its body, without Markdown fences:

```javascript
export default async function (input, tools) {
  const result = await tools.helper(input)
  return result
}
```

Declare `helper` in `tools`. Code returns JSON; it does not construct machine
Steps. No host filesystem, network, ambient imports, or secrets are available to
portable code. Use declared Tools. A finite routine usually needs no port.
Generation can use `conversation: true` and explicit bidirectional `port` limits
for continued interaction. Instructions without `model` or `language` are content,
not callable routines.

`tools` declares nested calls; `next` declares a successor receiving the prior
output. Classification declares an `output` JSON Schema and can select successors
through `next.select`/`cases`. Selections use singular RFC 9535 JSONPath such as
`$.output.decision`; content references use `!ref source_name`. `{{name}}` includes
source instructions, while `{{env.*}}` renders explicitly bound environment
values. These are separate mechanisms. Read the relevant shipped example before
using async calls, dynamic loading, or multi-step code.

Model instruction bodies can select runtime data with singular JSONPath tags:
`{{ $.input.goal }}`, `{{ $.parent.input.goal }}` or
`{{ $.parent.calls[0].output }}`. The immediate caller snapshot is frozen at
child admission; repeated `parent` follows ancestors and `next` adds no parent
level. Only selected values are inserted. Strings remain text; structured values
use canonical JSON. Leave blank lines before and after block substitutions.
There are no new `scope` or `reads` declarations. Native compilation derives the
ordinary `get_context` reader requirement; the receiving assembly must provide
and grant it. It is not automatically offered as a model Tool. A routine requiring
a caller cannot be invoked as a root without that caller; missing values fail
before inference. Internal call indices count all recorded Calls, including model
and preparation reads. Prefer caller input for stable application data.

`{{ $.state.plan.value }}` and `{{ $.state.plan.version }}` use the granted
`get_instance_state` reader. Existing `set_instance_state` remains the versioned
write operation. Own call and State selections refresh before each new model
decision; exact retries retain their prior read and prepared input. Parent-only
templates stay fixed for the invocation. Related values requiring one snapshot
belong in one State record. No key/parent means an explicit failure, not an empty
substitution. `$.output` does not exist during inference; after `next`, use
`$.input` for the preceding output. All selected content counts toward capacity.
Insertion is single-pass and never evaluates code or templates found in values.
Escape literal authored examples as `\{{ $.input.goal }}`; the backslash is
removed. Only authored model instructions are rendered, not historical messages,
Tool outcomes, loaded content or JavaScript bodies. The complete authoritative
reference is `env.native.format`, including reader boundaries and timing.

Routine Tools expose their declared business arguments directly. Do not wrap
arguments in `input`/`with` or pass configuration as a second code argument.
For optional internal request preparation, a generation routine may declare:

```yaml
configure:
  routine: choose_request
  fields:
    - effort
    - max_output_tokens
```

The named ordinary routine receives `{request, configuration, evidence}`.
`request` has context counts, available Tool names and the decision purpose;
`configuration` has enabled fields and permitted catalog/default declarations.
`evidence` contains bounded JSON text previews of input, instructions, summary,
messages, notifications and the latest exchange. Each preview carries its source
digest, byte size and `complete` flag; incomplete text is only a preview. Choose
execution settings from this representation; it is not full task-review evidence.
The primary generation still receives the exact original input and Tool schemas.
The configuration routine returns an object of enabled fields only.
Use a classifier with finite output alternatives for model-directed choices.
Settings omitted from that object keep the declaration defaults on each new
decision. Enable `model` separately to select provider/id or capability requirements,
and `tools` separately to mask callable names without removing their definitions.
Omission allows all; an empty list disables calls. Inspect catalog `tool_choice`
before selecting a subset: the connection must include `allowed_tools`.
The OpenRouter GPT-6 Luna request/stream connections support it on the pinned
OpenAI route. `model.select.tool_choice: [allowed_tools]` requests that capability.
Other connections may support only auto/none; do not work around a refusal by
trimming schemas or substituting a prompt instruction.
Model identity selection cannot
smuggle settings: enable each setting separately. Existing async/output flags,
ports, schemas, instructions, next and execution limits stay fixed. Unsupported
choices fail before inference. Configuration calls share the normal budget and
recovery; accepted retries keep their decision. Without `configure`, execution
uses the ordinary defaults with no configuration call.

Write manifest.yaml beside its source tree. Its directory bounds source discovery;
no main.md is required. External Tool requirements are derived against the build
catalog. CLI build obtains that catalog from the connected machine or
--catalog @targets.json offline. In-machine build_agent accepts
{manifest: "app/manifest.yaml"} with an optional manifest file version. Both use
the same compiler and exact closure.

Example:

```yaml
package:
  name: example/notebook
  version: "1"
agents:
  notebook:
    title: Notebook
    description: Organize notes and answer questions about them.
    entry: main
exports:
  - analyze
```

The agents map owns stable public IDs, titles and descriptions. Each entry names
a local callable routine by its technical frontmatter name. Several agents may
share a routine; changing an implementation name does not change a public ID.
Routine frontmatter describes the callable contract, not the agent's identity.
Selecting a prepared package lists its declared agents. Their entries are public
exports automatically. Additional exports, such as UI action handlers, stay
callable without appearing as agents. Omitting agents builds a library or data
bundle. A package can combine agents, library exports, skills and resources.
There is no root entry field.
`imports` selects another manifest, bundle file or retained root and optionally a public export. Exactly one of `manifest`, `bundle` or `root` is required alongside its local `name`. `resources` packages files
with `uri`, `mimeType`, and `path`; `interfaces` declares optional packaged offers.
No models, grants or execution budgets belong in this source manifest. Those are
selected by the receiving machine/preparation. Model connection IDs need not be
hardcoded into a portable composition.

Agent declarations require package metadata. Libraries may also name a release:

```yaml
package:
  name: example/food-diary
  version: 1.0.0
```

Package name/version describe distribution; agent IDs identify public offerings;
each agent's entry identifies its callable implementation. Selection IDs are
local installation slots, and exact addresses identify retained bytes.
Imports may reference a packaged library. The built closure captures its exact
content; preparation never resolves version labels or downloads dependencies.
`pack <file-or-https-url> <bundle> --format skill --package <JSON>` captures a
.skill ZIP as a native content library. `agent-plugin` accepts the Agent Plugins
1.0.0 skills-only profile and refuses MCP servers/client extensions explicitly.
`admit` accepts the same source flags; optional `--integrity sha256:<hex>` checks
the source bytes. The in-machine `import_package` Tool uses the same decoder
under its existing workspace read grant. No package hooks run on import.
Skill text and supporting files are opaque resources read through the imported
library's existing load/read_resource interface. Importing scripts does not
provide their interpreter, materialize a host workspace or install dependencies.
Use explicitly granted host operations for that work.

## Iterate through the common API

Use a fresh output filename for each build. CLI files are published exclusively.
JSON flags accept inline JSON or `@file` (including scalar strings and null).
All CLI responses are JSON; use `node clients/cli/main.ts` to omit npm's banner
when a script parses stdout.

```sh
npm run cli -- build examples/echo/manifest.yaml /tmp/echo-v1.bundle
npm run cli -- admit /tmp/echo-v1.bundle
npm run cli -- prepare <content-root> --permissions '[]'
npm run cli -- invoke <prepared-root> echo --request-id echo-v1-1 --input '{"name":"Ada"}'
npm run cli -- wait <execution-id> --timeout 60000
npm run cli -- inspect <execution-id>
npm run cli -- calls <execution-id>
```

Retain all returned roots and invocation IDs. A receipt proves admission, not
success. Inspect `outcome`, calls and actual effects. `wait` stops at completion,
input wait, or its observation timeout; a timeout does not stop machine work.
After a lost acknowledgement retry the same request ID, prepared root, export
and JSON input. Use a new ID for genuinely new work. Do not resume or restart a
completed test to inspect it. `resume` is explicit continuation, not observation.

For input-driven agents, use `read <port>` and
`send <port> --request-id <message-id> --input <JSON>` under their declared input
contract. `calls` reports nested work. `value <address>` reads retained evidence.
`cancel <execution>` explicitly stops attached work. Unknown external outcomes
remain unknown; only a justified owner reconciliation can release their capacity.

Editing source does not alter a prepared or running revision. Build, admit and
prepare a new root, then invoke it with a new request ID. Old work stays exact.
The start_agent Tool also accepts agent, the package's public agent ID. Supply it
when several declarations share the requested entry; this records which public
agent was opened without changing its execution authority. CLI invoke addresses
the callable export directly. Agents opens a selected declaration with its exact
package identity, preserving that name and description on existing work.
`preparations` lists bound revisions; `instances` observes launched work;
`installations` lists selected content roots with optional exact `preparation`
identities. Data and libraries need no fabricated launcher. Testing requires no selection.
When installation is requested, `select <id> <version> <prepared-root>` updates
membership. Use version 0 only for a new ID, then use the exact returned version;
versions are opaque journal positions, not counters to increment. Selecting null
removes membership without deleting history or stopping work.
The install_agent and check_installation receipts expose agents as an array of
public IDs. An empty array means the selection supplies no agent launcher.

## Verify the delivered behavior

Test the requested entry with realistic input, inspect the full recorded call
trajectory, and assert the actual result. For an application, test the complete
UI → process/endpoint → routine → result path, including errors, reload and
persistence. A successful compiler result or browser screenshot alone is not that
proof. Browser tests must use an isolated agent-owned page without taking user
focus. Ordinary page rendering does not require inference.

Services and HTTP resources use the same machine capabilities as in-app agents.
Use prepared exported recipients with explicit IO/authority. Never embed the
owner bearer token in generated pages/processes to bypass those grants. Mutable
workspace/server files are not frozen by a routine bundle. To capture code, use
import_directory, then import that root without `export` and reference it with
`!ref`. start_service accepts `program: {root, entry}`; optional `command` is its
interpreter and `cwd` is mutable working data. No dependencies are downloaded.
`scope: instance` explicitly attaches a service view to its admitted caller's
stable instance, without granting access or tying service lifetime to the view.
Omit scope for independent services and builder-owned probes. Separate
application data from replaceable content. A separate machine state does not
establish host process/filesystem isolation.

Keep artifacts and reports in the chosen workspace. Stop only resources started
for this task. Report what ran, which revision, observed outcome, and any remaining
limits. A scripted/fake model test proves mechanics, not live model task quality.

Host assemblies select components and bundles in one packages list, for example
`packages: [{id: notes, package: ./notebook/manifest.yaml}]`. Assembly entry names
an installation with one public agent, or `notes#notebook` to choose a specific
agent. It may also name a configured host Step or be null; startup:true requests
its launch. Machine defaults initialize once. Reopening never reinstalls a
user-removed selection or replaces a user-selected revision. Content edits require
an explicit new build/preparation/selection. Installation grants no authority.
