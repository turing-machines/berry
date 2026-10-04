# Installed component implementations

A component provides capabilities and owns their implementation and lifecycle.
An agent bundle defines behavior over granted capabilities. Machine mechanisms
admit work, constrain effects, retain observations and support continuation.
These are separate owners, even when the distribution ships them together.

| Owner | Responsibility |
| --- | --- |
| `machine/component.ts` | The `Component` base and dependency-scoped activation and cleanup. |
| `machine/components.ts` | Installed package revisions, configuration, dependencies, enablement and removal through versioned State. |
| `composition/components.ts` | Host construction and attachment of selected components to the machine. |
| `components/package.ts` | Supported package validation, acquisition and binding through Services and capability profiles. |
| `components/contracts.ts`, `host.ts`, `profile.ts` | Narrow contribution, host construction and package profile contracts. |
| `machine/permissions.ts` | Explicit versioned authorization ceiling, independent of installation. |
| `machine/models/provider.ts`, `machine/service-driver.ts` | Specialized model provider and service driver interfaces. |
| `machine/services.ts` | Service intent, restoration and exact process ownership references. |
| `machine/control/`, History, State, Schedules and UI | Foundation mechanisms, not installable provider packages. |

Concrete owners extend `Component<ComponentContribution>`: Computer, Browser,
MCP, Mail, Web, Container, Anthropic and OpenRouter. Their package descriptors live beside
their implementations. Adapters within a component translate protocols; they
are not another installation category. Shared storage, clocks, credential custody,
workspace and code execution bootstrap the machine before selections can be read.

## Implementation ownership

- `computer/` owns processes, PTY, sandbox integration, process journals and the
  process service driver. It uses the machine's existing Services lifecycle.
- `container/` owns immutable OCI image acquisition and exact local container
  identities. Docker owns execution; existing Services owns intent and recovery.
  The vendor CLI adapter is shared with Computer's Docker sandbox.
- `browser/` owns Playwright/CDP integration, browser operations and observations.
  Its optional browser view is an explicit contribution. The desktop's live CDP
  endpoint is host-owned and is never persisted as a user's portable setting.
- `mcp/` owns server connections, discovery, exact catalog bindings and transport.
  The distinct MCP Apps rendering profile remains in `adapters/mcp-app/`.
- `mail/` owns mailbox selection, admission queues and retained delivery cursors.
  `MailProvider` implementations own provider protocol and opaque scan boundaries.
  Resend is one provider. A send-only provider need not implement inbox access.
- `anthropic/` and `openrouter/` own their provider SDK integration. Model operation
  contracts remain in the machine; shared dialect algorithms stay shared.
- `web/` owns search and page extraction. The bounded HTTP client used by several
  owners remains in `adapters/http/`.
- `model-server/` supplies a separately running Python service, its protocol
  client and a supported transcription profile. Parakeet loading and decoding
  belong inside that service. There is no universal `InferenceComponent`.

## Selection and activation

The distribution initializes absent selections. Saved settings and removal
tombstones survive a changed distribution. The manager validates the published
configuration schema before a compare-and-swap write. An explicit host reopen
applies the selected graph; a settings acknowledgement is not live activation.
Old accepted work keeps its exact targets and refuses unavailable replacements.

`ComponentScope` captures object dependencies, activates each owner once and
cleans up in reverse order. A partially initialized owner is closed before its
failure is reported. A failed optional root does not require restarting its
independent peers. Binding validation precedes contribution publication; conflicting
resources, providers, drivers and malformed Tools fail their owner. Unknown cleanup is retained as uncertainty, never reported as
successful termination or retried by blindly starting a new process.

Built-ins currently use canonical singleton installation IDs because their
capabilities and physical profiles have stable host names. Acquired packages
support multiple named instances, such as `speech_home` and `speech_work`, whose
capabilities have distinct names. Do not claim arbitrary multi-instance support
for the built-in browser or computer.

## Packages and optional presentation

An acquired `package-v1` closure contains a `component-v1` description, explicit
dependencies, named service drivers, supported capability profiles and an optional configuration
schema. Acquisition reads a file or HTTPS URL, checks the supplied SHA-256 digest,
retains the closure and publishes the descriptor. It neither installs nor runs
the package. Local instance names are separate from distribution names.

Selecting an instance makes its supported capabilities candidates for future
preparation after reopening. It grants nothing to existing agents. Services owns
service intent and restoration; component management refers to those receipts
and observations instead of maintaining another supervisor. Process packages
carry retained programs and select an existing runtime. Container packages pin
an image ID or repository digest; the latter is pulled if absent. Images may
include runtime, libraries and model artifacts. Neither profile runs installation
scripts in the machine host or replaces an uncertain service.

The distribution initializes the permission ceiling only when none is saved.
Settings → Agent access changes it with State CAS; the next opening captures
that selection for preparation and delegation. Installing a package grants
nothing. Revocation limits new preparation; accepted work retains its original
grants and exact bindings. Removal can make those bindings unavailable without
redirecting them to another implementation.
Direct active host Steps retain their startup compatibility gate: an explicit
incompatible ceiling change refuses reopening before dispatch. Accepted native
preparations carry their own recorded grants; these are distinct contracts.

Settings and optional views use authenticated machine resources. A contributed
view names an owned resource and a client profile. The host validates ownership;
each client decides compatibility (the app currently renders `browser` and `json`).
Unsupported views remain visibly unavailable without disabling the underlying
capabilities. Headless execution needs no renderer. The package profile currently
does not load downloaded React code or arbitrary in-process host modules.

Current limits are deliberate: changes apply at reopen, there is no arbitrary
installation script, dependency solver, multi-host container scheduler, separate weight downloader,
automatic data migration or downloaded UI-code loader. Built-in revisions are
declared compatibility revisions; acquired releases are exact content roots.
Process liveness, operation availability and evaluated task quality remain
different observations.

## Extension contracts

An independent trusted implementation supplies a class implementing `ComponentType`
and inheriting `Component<ComponentContribution>`. Its static package declares
identity, compatibility revision, dependencies, capabilities and configuration.
The constructor receives the selected `ComponentRecord`, explicit host facilities
and declared component objects. Register that class through `HostComponents`'s
`types` argument; no machine module needs a vendor-specific branch. Contributions
use specialized interfaces, not methods added to a universal component base.

`BindingContext` exposes component-scoped State collections, retained Content and
authorized input admission. It contains no Machine, raw History or ambient
execution API. Existing Mail collection names retain their historical mapping.
This is a dependency boundary for trusted host implementations, not a security
sandbox for downloaded JavaScript. Host construction remains separate from
per-machine attachment of deliberately shared resources.

Acquired declarative packages select supported profiles without loading host code:
`mcp.http.v1` reuses the MCP SDK and exact catalog semantics;
`inference.transcription.v1` binds the model server's transcription operation.
New wire protocols need a trusted profile implementation. A new model provider
implements `ModelProvider`; a new execution backend implements `ServiceDriver`.
The receiving owner validates these contracts. No universal inference API,
second execution journal or component-specific scheduler is introduced.

```json
{
  "implementation": "component-v1",
  "dependencies": [],
  "services": {},
  "capabilities": {
    "gateway": {"profile": "mcp.http.v1", "definition": {"connection": "remote", "tools": ["read"]}}
  },
  "views": [{"id": "status", "title": "Provider status", "profile": "json"}]
}
```

The package envelope retains this root. Instance configuration supplies
`connections.remote.url` and optional credential-referenced headers. Local
services instead declare `{driver, configuration}` under `services`; capabilities
may reference a declared service. Instance settings cannot override package-owned
service fields. Two installed instances receive distinct capability names and
service identities; they share neither credentials nor invocation authority.

The authenticated `components` resource publishes `ComponentSnapshot` with
`contract: components-v1`: selected package/configuration State versions, selected
and applied permission versions, activation observations and Services observations.
Activation names `id`, `revision`, `appliedVersion`, `status` and optional `reason`.
`ready` means bindings were admitted, not that a model is loaded, a service is
healthy, an external effect succeeded or task quality was evaluated. Service
status and typed capability observations provide those separate facts. The
administration API uses CAS for selection and authorization; stale writes refuse.

See [the model server](model-server/README.md) for packaging and local operation.
Controlled contracts are exercised by `tests/components.test.ts`,
`tests/component-contracts.test.ts`, `tests/component-installations.test.ts`,
`tests/container.test.ts`, `tests/model-server.test.ts`, the mail,
MCP and service tests, and the isolated Windows `components` journey described
in [the evaluator guide](../evals/README.md).
