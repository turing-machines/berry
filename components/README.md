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
| `components/secrets/component.ts`, `vault.ts` | Managed Berry Vault, encrypted values, destination grants and atomic revision checks. |
| `machine/secrets.ts` | Store family and consumer interfaces; immutable State references and scoped resolution, with no duplicate grants or values. |
| `composition/secret-resource.ts` | The authenticated Secrets administration resource, shared by Settings, contextual setup and the connected CLI. |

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
- `models/provider.ts`: ModelProviderComponent contributes itself through the
  ordinary component lifecycle and defines description/connection operations.
  It imposes no credential or transport requirement. AnthropicComponent and
  OpenRouterComponent own their `models.yaml`, normalization and wire protocols;
  their API-key custody uses `models/credential.ts`. Models remain resources of
  the configured instance, not separately installed components.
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

A model provider's `connect` result requires an opaque, nonsecret `identity` for
the concrete resource/account/route scope. The catalog combines that identity
with execution-relevant descriptor fields; price, documentation source and
observation date are retained observations. A provider may supply `authorize()`
to check current access before dispatch and recovery. This check must not submit
model work. Failure before dispatch records a refusal without a Usage receipt;
failure during recovery preserves the earlier uncertainty. API-key components
capture a custody value revision and recheck its current destination grant.
Credential revision is not proof of the provider's upstream account identity.
Local implementations need neither API keys nor an authorization callback.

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

The Components tab opens a searchable installed-component overview with implementation
icons, descriptions and observed status. Selecting a component opens its settings;
package identities, revisions and dependency bindings live under Advanced.
Import/install and Agent access have separate screens; the Secrets tab owns API
key management. Removed instances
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

Settings first performs a non-mutating `dryRun` of component changes using the
same configuration and dependency laws. Changes affecting accepted preparations
or dependent components show an impact review. Its digest is confirmed against
component/application State versions inside the write transaction; stale reviews
must be repeated. A review does not import candidate code, contact providers or
prove compatibility. The low-level administration API still supports direct CAS
selection for explicit callers.

Agents exposes an explicit resource-update review. It prepares the original
retained content with unchanged permissions through the existing API, shows
changed binding identities, then selects the proposed preparation with CAS only
on confirmation. Existing instances keep their prior contracts and history;
the confirmed view can start a new conversation instance with the selected
resources. This neither resumes old effects nor migrates instance state.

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
providers, service drivers, host channels, environment observations or optional views.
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

Provider descriptions enter ModelCatalog only through activated contributions.
The distribution has no separate provider registry. Assemblies may set model
preference; packages determine supply and permissions determine access. Installing
an independent provider needs no central model row or vendor branch. Two instances
of the same shipped provider use separate connection namespaces and credential
destinations. `tests/provider-components.test.ts` exercises acquired provider
code, two agents, replacement/removal, preserved outcomes and separate accounts.
These controlled checks do not establish external account continuity or real
supplier compatibility. Catalogs currently use packaged, dated descriptions;
automatic discovery and independent pricing revisions remain undelivered.

Production-hardening witnesses in `tests/component-changes.test.ts` cover atomic
review invalidation and impact on two selected agents. `tests/component-recovery.test.ts`
acquires independent code, activates it, records work in SQLite, applies an update
that fails to activate, and explicitly returns to the compatible release. Both
agents' selections, user State, machine identity and historical results survive.
`tests/component-upgrade.test.ts` checks explicit re-preparation after an
incompatible resource change without rewriting old preparations or their results.
Module closing during asynchronous import releases its exact temporary directory;
distribution loading publishes no partial catalog after a failed load.

The component envelope is broader than the current model catalog. Generation and
classification have published model connections; finite PCM transcription has a
separate operation contract. Other audio/media/session operations require their
own supported schemas and lifecycle witnesses. BYOK custody does not itself
deliver paid gateway access. The [provider audit](../docs/PROVIDER_INTEGRATION_AUDIT_2026_10_04.md)
separates current capabilities from managed billing, durable jobs, callback
ingress, media retention and supplier-specific commercial launch gates. No
second commercial wallet or vendor registry belongs in ComponentManager.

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

The configuration follow-up passed the full check (1,108 passing tests, five
infrastructure skips), followed by 47 targeted assembly/configuration checks.
Packaged configuration, settings and retained-agent upgrade passed on artifact
`c2f3f10dea82092c599c911cda7d35affb4ea3883e1799f3af1b41c7ec0743eb`
at `/tmp/berry-eval-XFdpIA`, `/tmp/berry-eval-nniTSd` and `/tmp/berry-eval-rd0VwT`.
That artifact is delivered in `C:\Berry`. A later source fix pins Tailwind input
discovery; its generated UI bytes equal this tested artifact, and its 47-test
UI/installation run passed. The two selected delivery agents were prepared from
their unchanged retained source/grants against the new UI catalog; both remained
available after reopening. Their previous preparations/instance histories are
retained, not migrated. See the research execution record for identities and scope.

The standalone web-client management journey is `evals/scenarios/component-settings.ts`.
It builds its frozen source in an isolated trial and verifies an independently
packaged component, nested settings, application after reopening and removal.
It also checks hidden settings in the overview, search, disabled filtering, draft
preservation, removal confirmation and a narrow layout, and retains light/dark
screenshots. It now changes an independent operation shared by two agents, reviews
the component impact, and explicitly updates one agent's original retained source
against the changed binding; the other acceptance and the original result remain
unchanged. These UI observations do not establish Windows acceptance.

The production-hardening source passed `npm run check`: 1,136 tests passed, five
were skipped, and both TypeScript checks and the 324-file architecture check
passed. The isolated web journey passed at `/tmp/berry-eval-X3fT5W`. Its earlier
attempt at `/tmp/berry-eval-0Arlbr` is retained: the fixture's assembly omitted its
Vault selection and therefore correctly provided no writable credential store.
The repaired fixture explicitly installs that component in the same assembly
used for reopening. These results do not establish managed reseller billing.
The packaged Windows upgrade journey passed at `/tmp/berry-eval-NPOra5` on
artifact `45624b0ba2f4a00886e447a6511f5dcfb0c6b7a51363df5ddb2c39f0b6070a18`.
It first preserves the old search dependency across migration, then explicitly
changes providers and selects the agent's reviewed new preparation through the
UI. The old preparation remains unavailable under the incompatible provider;
its completed evidence is unchanged. No search or model request is dispatched.
The full packaged component-management journey also passed at
`/tmp/berry-eval-sRoY0T` on that artifact, covering credential setup, reviewed
configuration, application after reopening and reviewed removal with the prior
Mail outcome retained. The exact artifact was delivered to `C:\Berry` by
differential replacement: two changed files, both verified against the manifest.
Read-only startup observation confirmed the same machine identity/generation and
two available selected agents. No deployment backup or user-state reset occurred.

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

Settings exposes General, Components and Secrets in that order. Secrets is the
one credential management page and uses the `secrets` resource. Components keeps
its credential-reference fields, but no longer carries a nested credentials page,
credential snapshots or credential mutation actions. Package `credentials` metadata
declares field paths (including `*` for account arrays), exact destinations and
approved environment candidates. The generic form offers saved keys and Add key
through one shared SecretEditor. Only explicit overrides are saved; inherited
defaults remain distinguishable, including explicit values equal to a default.

Storage components declare `secret-store-v1` and contribute `SecretStore` through
their ordinary Component lifecycle. The store owns values, hints, destination
grants and atomic expected-revision writes; read-only stores omit `write`. State
owns immutable reference-to-store/account/item associations. Consumer `SecretResolver`
exposes only scoped `use`, returning the private value and its opaque revision;
runtime scopes are declared separately as `secretUses`. Storage `read` supplies
that revision atomically with the value and grants. Unrelated store writes do not
change a value revision. Model connections recheck current access and their pinned
revision before dispatch; a revision is not proof of an upstream account.
Declarative execution profiles derive exact reference/destination pairs from
admitted connection inputs. Same-name items in other stores are never substitutes.
The local implementation, worker reconstruction path and offline CLI writer have
been replaced by this contract. Trusted host modules remain unsandboxed.

New environment imports use the package's declared variable name, such as
`OPENROUTER_API_KEY`; named installations append an uppercase instance suffix.
The shared contextual editor suggests the same name. Import provenance is a
description, never a generated `imported.*` naming convention. Secrets snapshots
separate the immutable machine reference `id`, its user-facing `name`, and the
provider's `item`. State owns the name on the same reference record, not a second
alias registry. The bounded migration renames only proven former auto-imports;
existing component configuration, accepted bindings, provider items and encrypted
values remain unchanged. Collisions refuse renaming instead of redirecting a key.
Mutation requests and component settings use the immutable reference. The original
`list_secrets` Tool contract still publishes that reference in its `name` field,
with the display name in its hint when different. Arbitrary custom names and
vendor item identifiers are not forced into an environment-variable grammar.
Completed import intent belongs to component setup, so changing its proposed
name cannot resurrect a removed key from the environment.
This distinguishes the familiar environment-variable naming convention from
resource identity, as illustrated by the separate name and ARN in
[AWS Secrets Manager metadata](https://docs.aws.amazon.com/secretsmanager/latest/userguide/whats-in-a-secret.html).

Production desktop/HTTP startup uses one approved environment allowlist and imports
initial credentials once into the selected Berry Vault. State records pending
provenance before custody dispatch. Collisions and ambiguous sources require an
explicit choice; uncertain imports never retry the original write. Existing
selections and removal markers prevail. Store faults leave recovery settings open.
The legacy Electron credential file is deleted only after import is confirmed or
an explicit saved reference supersedes it. Desktop wraps the master key through
safeStorage; headless hosts without a key protector use the documented private
key-file mode. Neither selected store removal nor component removal deletes values.
The low-level model
connection API still accepts an explicitly injected key for controlled tools/tests;
it is not a second managed credential store. Model keys are captured for an opened
host; rotation/removal takes effect on reopening, while new process/mail/search
uses resolve custody at dispatch. No claim of revoking a remote request already sent
is made.

The Secrets refactor passed the common check (1,136 tests, five skips), the browser
settings journey and the packaged Windows component journey. The latter verifies
OS-wrapped key custody and shared contextual key entry without external provider
calls. Manifest `e6f34bd3752a5ecda7f70d92968d23633256bb529f79374663534c665a1ea733`
was delivered to `C:\Berry`: 62 changed files verified, two retired. Machine identity,
generation, credential metadata and existing component statuses were preserved;
Berry Vault became a ready managed installation and the raw master-key file was
removed only after successful protected reopening.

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

## Resource implementations

The public SDK exports Resource, ModelResource, GenerationResource,
ClassificationResource and BrowserResource. A model provider's connect returns the concrete resource,
whose implementation owns the SDK client, immutable descriptor and captured
access identity. The catalog derives selection and authorized, metered bindings
from that owner; old descriptor/operation connection records are not accepted.
ModelResource does not impose finite Tool methods: those belong to its
GenerationResource and ClassificationResource specializations. The SDK also
exports their operation input/output types and descriptor types.
An independently installed implementation is exercised in
[provider-components.test.ts](../tests/provider-components.test.ts).

PlaywrightBrowserComponent interprets installation settings and publishes one
PlaywrightBrowserResource. That resource owns the MCP connection, context,
serialized operations and cleanup; BrowserView projects the same context and
shares its operation queue. BrowserResource has no Playwright or UI dependency.
Its finite Tools use ordinary machine bindings. Direct test/script consumers
construct the resource, not a component with a second execution facade.

Closing the resource fences new and queued work, waits for local cleanup and
releases its use once. Local contexts are owned. CDP connections are borrowed:
even browser_close disconnects without requesting closure of external pages or
the browser service. Explicit browser_tabs close targets a particular tab.
Configured remote endpoints affect identity; a host-owned embedded profile's
disposable bridge address does not. The old browser version omitted installation
and endpoint scope and is not accepted as an alias of the strengthened binding.
History stays readable; new work requires a compatible preparation.
[browser-resource.test.ts](../tests/browser-resource.test.ts) checks ownership,
queue shutdown, independent contexts and actual CDP page preservation.

Host presentation uses ComponentContribution.channels and HostChannel; retained
package content uses ContentResource. Neither inherits Resource. The published
HTTP resources route and packaged resources representation are unchanged.
The [Resource contract](../docs/RESOURCES.md) specifies the root; the
[capability plan](../docs/CAPABILITY_COMPOSITION.md#resource-migration-order)
tracks remaining integrations and device migrations, plus verification evidence.
