# Component implementation and management

The normative architecture is [Components](../docs/COMPONENTS.md). Primary-source
comparisons and the current refactor execution record are in
[Modular platforms](../docs/MODULAR_PLATFORM_RESEARCH_2026_10_04.md).
This tracked guide describes executable contracts; a target requirement is not a
claim of universal package compatibility.

## Owners

| Owner | Responsibility |
| --- | --- |
| `machine/component.ts` | Abstract Component and dependency-scoped activation/cleanup. |
| `machine/components.ts` | Package descriptors, installed selections, schema validation, CAS, dependencies and removal tombstones. |
| `assemblies/packages.yaml`, `composition/distribution.ts` | Trusted distribution index and loading of advertised package classes/manifests. |
| `assemblies/assistant.yaml` | Default new-machine configuration: one flat packages list, including bundled applications. |
| `composition/components.ts` | Construction from saved package selections and admission of contributions. |
| `composition/configuration.ts` | One current configuration projection over component and behavioral selection owners; no duplicate store. |
| `composition/component-migrations.ts` | Bounded migration of recognized old declarations; never automatic latest-version selection. |
| `components/package.ts`, `profile.ts`, `module.ts`, `sdk.ts` | Exact acquired releases, capability/service profiles and the trusted host-module SDK. |
| `components/contracts.ts`, `host.ts` | Narrow construction and contribution interfaces. |
| `machine/permissions.ts` | Authorization ceiling, independent of installation. |
| `machine/services.ts` | The one service-intent and recovery owner. |
| `adapters/secrets/vault.ts` | Credential values and exact destination grants, outside History and component settings. |

Control, History, State, Schedules, application Installations and UI authority
remain machine foundation. Components supply capabilities. Behavioral bundles
use those capabilities through ordinary preparation and Control.

## Implementation versus family

`Component<T>` is the lifecycle base. Concrete classes own their actual clients,
configuration and cleanup. Family bases own real shared behavior or operations:

- `computer/contract.ts`: ComputerComponent and the optional ProcessExecutor
  contract. `LocalComputerComponent` owns local launch, workspace operations,
  durable process journals and its contributed process service driver. A remote
  implementation need not provide local-path execution or inherit those journals.
- `mail/component.ts`: MailComponent shares admission, queues and cursor behavior.
  `ResendComponent` supplies Resend mailboxes; `ResendMailProvider` owns wire
  requests and the provider cursor. Send-only providers need no inbox interface.
- `models/component.ts`: ModelComponent resolves selected custody references.
  AnthropicComponent and OpenRouterComponent own model encodings, normalization
  and provider operations. Catalog model connections remain separate resources.
- `web/search-component.ts`: SearchComponent owns the search Tool contract.
  SerperComponent supplies Serper. DuckDuckGoComponent is an explicit alternative;
  a missing Serper credential never switches vendors. WebComponent independently
  owns HTTP fetch and preview.
- `browser/`: the Playwright implementation and optional view. A remote browser
  can supply another compatible implementation without this concrete object.
- `sandbox/`: DockerSandbox is an installed owner of isolation settings and launch preparation. Local Computer selects it through an optional `docker-process-sandbox-v1` dependency. A host-required boundary cannot be removed or weakened through installation settings.
- `container/`: the Docker service implementation and immutable image acquisition.
- `mcp/`: MCP connections and discovery. Computer is an optional selected
  dependency: HTTP-only MCP works without it; process transport requires the
  public ProcessExecutor contract. No concrete local Computer import is allowed.
- `model-server/`: separately running model infrastructure, operation profiles
  and package construction. Parakeet belongs in the server, not the client adapter.

MCP is one possible internal protocol, not the base class of every component.
Shared codecs/HTTP libraries are not additional fake installed components.

## One descriptor

A `ComponentPackage` identifies `id` and exact `revision`; acquired releases also
have `release`, an exact retained reference. It declares `capabilities`, required
`dependencies`, optional `optionalDependencies`, optional provided `contracts`, a `configuration` Schema and
optional valid `defaults`. `presentation` contains:

```json
{
  "name": "Independent Browser",
  "description": "Browser automation through an external service.",
  "publisher": "Example Vendor",
  "version": "2.1",
  "family": "browser"
}
```

Presentation identifies the implementation and aids discovery. It neither grants
permission nor authenticates the publisher. Retained older descriptors may lack
presentation. Improving display metadata does not replace executable meaning;
capabilities, dependencies, settings contracts and exact release remain pinned.

A dependency names a required contract and explicitly selects an installed ID.
The selected provider must advertise that contract (legacy package-identity
requirements remain exact). Matching a family label is insufficient. Concrete
activation must still enforce any operation and locality requirements.

The UI uses this descriptor and its schema. It supports nested objects, arrays,
optional fields, numbers, booleans, enums, constants, alternatives and unrestricted
JSON values through structured editing. The machine's schema validator admits
saved settings. Configuration is not an arbitrary JSON Schema dialect; unsupported
keywords fail instead of disappearing from validation.

Package defaults merge with explicit `config` overrides using the shared recursive
object merge; arrays, scalars and null replace. State retains only the overrides.
Resetting a form removes them. New machines initialize their declared packages
once; saved selections and removals remain authoritative when distribution
defaults change. `assemblies/packages.yaml` advertises implementations and source
manifests; it does not activate them. Common host code has no concrete vendor list.

Settings opens a searchable installed-component overview with implementation
icons, descriptions and observed status. Selecting a component opens its settings;
package identities, revisions and dependency bindings live under Advanced.
Import/install, Agent access and API keys have separate screens. Removed instances
leave the installed overview but their packages remain available for explicit
installation. A pending-changes banner explains the host restart boundary.
Unsaved component settings can be kept or discarded when going back, and removal
requires confirmation. The client displays the acknowledged saved record while
waiting for its subscription to catch up; it does not become a selection owner.

## Management lifecycle

1. **Acquire** a file or HTTPS release with its expected byte digest. This retains
   the closure and publishes a catalog entry; it does not install or run it.
2. **Install** an exact release under a local instance ID with configuration and
   dependency selections. State CAS prevents a stale editor overwriting a choice.
3. **Configure credentials** through authenticated custody administration. Settings
   contain names, never secret values. Snapshots return names, hints and permitted
   destinations. Rotation/removal does not erase a component or its history.
4. **Apply** by reopening the host. Desktop Settings can request reopening of the
   connected local machine; the request cannot reopen a different remote machine.
   A settings receipt is not proof that the new implementation is active.
5. **Inspect** selected versus applied versions, contribution failures, optional
   views and service observations. Binding readiness is not external service health.
6. **Disable/enable** desired binding through the same versioned selection.
7. **Update** by acquiring/selecting another exact release and validating its full
   configuration. Failed validation leaves the prior selection intact.
8. **Remove** the instance with a versioned null selection. The tombstone prevents
   changed distribution defaults from resurrecting it. Historical results remain.

Returning to an earlier compatible release is another exact selection. It does
not undo a migration or an external effect. Removal, artifact eviction and data
purging are distinct. No automatic rollback copies of desktop distributions are
created. Retained History/Content is not a deployment backup.

Component installation never grants access to an existing agent. Agent access
uses the separate permissions owner. Accepted executions retain their original
bindings and refuse unavailable replacements instead of redirecting calls.

An absent external Tool can retain an exact refusal binding so the prepared agent
stays openable with a warning. Available capabilities remain usable; missing new
operations return `resource_unavailable`. Earlier uncertain effects are never
reconciled by that refusal and keep their reservations. Missing models/runtime or
changed derived identities can still prevent exact preparation recovery.

## Construction and execution profiles

A trusted `ComponentType` has a static package descriptor and a constructor
receiving ComponentHost, the installed ComponentRecord and explicitly bound
component dependencies. It returns an actual Component owner, not a factory of
anonymous wrappers. `start()` publishes a ComponentContribution: bindings,
providers, service drivers, resources, environment observations or optional views.
Late machine access is scoped through BindingContext. It is not a security
sandbox for trusted host code.

The catalog can contain competing implementations. Activation rejects conflicts
in actual binding, driver, provider, resource and environment identities before
publishing that owner's contributions. Independent roots remain available.
Physical profile and operation names still determine whether two instances can
coexist; removing the canonical-ID restriction is not proof that every vendor
supports concurrent instances.

Acquired `component-v1` payloads use the existing `package-v1`/bundle transport.
They declare services, capability profiles, optional presentation, configuration,
defaults, contracts and views. Capability profiles receive the complete selected
configuration, alongside explicit connection data. Current profiles implement
MCP HTTP and transcription. Managed programs and containers use existing Services.
Unknown profiles fail before activation.

Acquired `host-module-v1` releases retain a program directory and `.mjs` entry.
They require implementation presentation, capability IDs, dependencies and explicit
trust of the exact release. Acquisition validates and retains bytes without import.
Activation materializes a private directory, supplies `berry-sdk.mjs`, and imports
the default exported subclass of the actual Component. The class owns its clients,
contributions and cleanup. There is no proxy Component around it. The temporary
code directory is released after its instances close; it is not a rollback copy.

This execution profile uses Node ESM, bundled relative dependencies, Node built-ins
and the supplied SDK. It does not install npm dependencies or run package scripts.
Code runs with full host privileges. Constructors and module initialization must
be effect-free; `start`/`close` own activation and cleanup. Structural checks cannot
prove that arbitrary trusted JavaScript obeys those requirements or terminates.
Profile version `host-module-v1` is the compatibility boundary; an incompatible
future SDK needs another profile and explicit migration/conformance.

Host module capability names are declared global identities. Declarative profile
capabilities are instance-prefixed. Conflicting active owners fail admission; a
new vendor never silently replaces another implementation. A host class can bind
other host-class dependencies. It cannot currently depend on a later Services-backed
profile instance; that unsupported graph is refused. Profile instances may depend
on already admitted implementations. No second manager or service supervisor exists.

Optional views identify an owned resource and supported renderer profile. Current
clients render browser and JSON observation views. Unsupported optional views are
visible as unavailable; they do not grant an application surface's authority.
Headless component execution does not need a renderer.

## Verification and remaining boundaries

Controlled tests cover selection/update/removal, stale writers, dependency failure,
reverse cleanup, independent contributions, scoped accounts, two agents reusing an
acquired implementation, typed vendor dependencies and metadata-only credential
administration. The packaged desktop journey lives in
`evals/scenarios/components.ts`; its evidence is separate from unit/API checks.

`tests/machine-configuration.test.ts` covers package defaults, overrides,
distribution-independent components, persistent edits/removal and changed-default
isolation. `tests/partial-agent.test.ts` covers optional Tool loss, retained
uncertainty and restoration. `evals/scenarios/machine-configuration.ts` observes
the flat configuration and a partly available agent in the packaged Windows
client without inference or a real search request.

The standalone web-client management journey is `evals/scenarios/component-settings.ts`.
It builds its frozen source in an isolated trial and verifies an independently
packaged component, nested settings, application after reopening and removal.
It also checks hidden settings in the overview, search, disabled filtering, draft
preservation, removal confirmation and a narrow layout, and retains light/dark
screenshots. These UI observations do not establish Windows acceptance.

The 2026-10-04 overview/settings revision passed that web journey
(`/tmp/berry-eval-fLyJoF`) and the isolated packaged Windows `components` journey
(`/tmp/berry-eval-U1uQdL`). The latter configured credentials, applied provider
settings, changed agent access and removed Mail while retaining its prior result.
The full Windows distribution `0f4837033e85b83a4c571a76c22225d238955514fce74e44c62c2c8add522f5b`
was delivered to `C:\Berry`; changed files were verified and startup retained the
machine identity and generation. Neither journey tests live provider task quality.
`tests/component-modules.test.ts` verifies exact trust, real downloaded class
activation, update and retained outcomes after removal. These checks do not prove
native Windows acceptance, arbitrary vendor behavior or live model quality.

Production desktop/HTTP startup imports supplied initial credentials into SecretVault
once. Completion markers contain no secret values. Existing explicit selections
win; later rotation/removal cannot be undone by the old environment. The legacy
Electron credential file is deleted after successful opening. The low-level model
connection API still accepts an explicitly injected key for controlled tools/tests;
it is not a second managed credential store. Model keys are captured for an opened
host; rotation/removal takes effect on reopening, while new process/mail/search
uses resolve custody at dispatch. No claim of revoking a remote request already sent
is made.

Resend revision 2 exposes only mailbox identity, address and custody name. Exact
recognized revision-1 settings migrate to it while the provider's operational
configuration/version stays identical. MCP revision 2 preserves the selected Computer dependency while allowing HTTP-only
instances to omit it. Computer revision 2 names its optional sandbox dependency; Web revision 2 separates fetch/preview from Serper; provider
revision 2 introduces custody references. Historical selections/results are never
rewritten. Unsupported old settings stay unavailable for explicit correction.

See the research execution record for current verification and delivery evidence.

## Minimal independent host module

Retain an ESM program directory whose `entry.mjs` contains:

```js
import {Component} from './berry-sdk.mjs'

export default class Reader extends Component {
  constructor(host, installation, dependencies) {
    super(installation.id, [...dependencies.values()])
    this.label = installation.selection.configuration.label
  }
  start() {
    return {bindings: [{id: 'example.read', version: '1', tool: {
      definition: {name: 'example.read', description: 'Read this configured label.'},
      execute: async () => ({isError: false, content: this.label}),
    }}]}
  }
}
```

Its payload, inside the existing `package-v1` distribution, declares:

```json
{
  "implementation": "host-module-v1",
  "program": {"$ref": "<retained program directory address>"},
  "entry": "entry.mjs",
  "dependencies": [],
  "capabilities": ["example.read"],
  "presentation": {
    "name": "Example Reader",
    "description": "A separately distributed label reader.",
    "publisher": "Example Vendor",
    "version": "1.0",
    "family": "data"
  },
  "configuration": {
    "type": "object",
    "properties": {"label": {"type": "string"}},
    "required": ["label"],
    "additionalProperties": false
  },
  "defaults": {"label": "Personal"}
}
```

The placeholder address must be replaced by the actual program root and its
complete closure included. `buildDirectory`, `Memory`, `exportBundle` and
`packageBundle` are the existing content/distribution building blocks; the
executable end-to-end example is `tests/component-modules.test.ts`. Acquire its
file plus byte digest in Settings, select its instance/configuration and exact
trust, then apply. Agent authorization remains a separate explicit operation.
The test also demonstrates update, disabling, return to the prior release,
removal and historical outcome preservation through the normal administration API.
