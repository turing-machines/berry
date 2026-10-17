# Component implementation and management

The normative architecture is [Components](../docs/COMPONENTS.md). Primary-source
comparisons and the current refactor execution record are in
[Modular platforms](../docs/MODULAR_PLATFORM_RESEARCH_2026_10_04.md).
This guide follows [Platform terminology](../docs/TERMINOLOGY.md). It describes
implemented contracts and explicitly labeled future work. Current Resource owners
and finite transcription are covered by the
[resource execution record](../docs/CAPABILITY_COMPOSITION.md#18-current-resource-owners-and-finite-transcription).
Older test counts and desktop deliveries below certify
only their recorded source/artifact, not the current working tree.

## Owners

| Owner | Responsibility |
| --- | --- |
| `machine/component.ts` | Abstract Component and dependency-scoped activation/cleanup. |
| `machine/components.ts` | Package descriptors, installed selections, schema validation, CAS, dependencies and removal tombstones. |
| `distribution.yaml`, `composition/distribution.ts` | Trusted distribution index and loading of advertised package classes/manifests. |
| `assemblies/assistant/machine.yaml` | Default new-machine configuration: one flat packages list, including bundled applications. |
| `composition/components.ts` | Construction from saved package selections and admission of contributions. |
| `composition/configuration.ts` | One current configuration projection over component and behavioral selection owners; no duplicate store. |
| `components/package.ts`, `profile.ts`, `module.ts`, `sdk.ts` | Exact acquired releases, capability/service profiles and the trusted host-module SDK. |
| `components/contracts.ts`, `host.ts` | Narrow construction and contribution interfaces. |
| `machine/permissions.ts` | Authorization ceiling, independent of installation. |
| `machine/services.ts` | The one service-intent and recovery owner. |
| `components/secrets/component.ts`, `vault.ts` | Managed Berry Vault, encrypted values, destination grants and atomic revision checks. |
| `machine/secrets.ts` | Store family and consumer interfaces; immutable State references and scoped resolution, with no duplicate grants or values. |
| `machine/device.ts`, `machine/audio.ts`, `components/audio/` | Device access/observation and AudioCapture contracts; configured WASAPI/ALSA packages supply per-device owners, bounded capture and retained provenance. |
| `composition/secret-resource.ts` | The authenticated Secrets HostChannel, shared by Settings, contextual setup and the connected CLI; distinct from the supplied custody Resource. |

Control, History, State, Schedules, application Installations and UI authority
remain machine foundation. Components supply capabilities. Behavioral bundles
use those capabilities through ordinary preparation and Control.

Fresh-development correction (2026-10-10): keep one current implementation of
each component. Generation subclasses, superseded distribution entries and the
automatic component-generation migration table are removed. Saved selections
and accepted Targets are not rewritten or aliased; explicit review owns any new
selection. MCP host configuration and agent connection schemas remain separate
because they express different authority, not historical release generations.

## Implementation versus family

`Component<T>` is the lifecycle base. Concrete classes own their actual clients,
configuration and cleanup. Family bases own real shared behavior or operations:

- `computer/contract.ts`: consumers borrow one ProcessResource from their
  activated Component dependency through ComponentContext, without a separate
  ComputerComponent inheritance family.
  Consumers require their actual role: `processExecutor(resource)` checks direct
  launch, while durable `own`/`attach` access does not promise `start`.
  `machine/computer.ts` owns the process-only family and handle contract; it
  promises no local filesystem, GUI or isolation. LocalComputerResource in
  `computer/resource.ts` owns local execution, command sessions and durable-owner
  access. Its component constructs and contributes that owner and the process
  service driver. Services still owns intent; a remote implementation need not
  inherit local process journals. The shared host Workspace is borrowed.
  Optional `ProcessExecutor.directory(path)` resolves a working directory in
  that supplier's execution scope. LocalComputerResource uses its supplied
  Workspace and refuses when that policy is absent or the owner is closed.
- `mail/component.ts`: MailComponent activates configured MailResource owners
  through `machine/mail.ts`, with optional sender/inbox interfaces.
  `ResendMailResource` owns provider requests, captured credential scope and
  cancellation. `mail/mail.ts` supplies the machine-bound admission queue and
  cursor/delivery operations through existing State/Endpoint. It has no second
  mailbox registry. A send-only implementation need not implement an inbox.
  Sender/inbox revision 2 publishes concrete limits and receiving identifiers
  through the existing scoped `addresses` action. Resend revision 3 requires an
  explicit existing webhook event source for envelope-authorized receiving;
  omitting it supplies sending only. Berry Account Mail revision 2 uses the public
  Cloud contract, with its own rights and limits. See [Mail](../docs/MAIL.md).
- `models/provider.ts`: ModelProviderComponent contributes itself through the
  ordinary component lifecycle and defines description/connection operations.
  It imposes no credential or transport requirement. AnthropicComponent and
  OpenRouterComponent own their `models.yaml`, normalization and wire protocols;
  their API-key custody uses `models/credential.ts`. Models remain resources of
  the configured instance, not separately installed components.
- `web/search-component.ts`: SearchComponent activates search access.
  `machine/search.ts` owns SearchResource; concrete SerperSearch and
  DuckDuckGoSearch owners supply ordinary Tool projections. SerperComponent supplies Serper. DuckDuckGoComponent is an explicit alternative;
  a missing Serper credential never switches vendors. WebComponent independently
  owns HTTP fetch and preview.
- `browser/`: the Playwright implementation and optional view. A remote browser
  can supply another compatible implementation without this concrete object.
- `sandbox/`: DockerSandboxComponent supplies DockerSandboxResource, which owns
  the Docker client, isolation configuration and process-capacity accounting.
  Local Computer selects this concrete durable-owner integration through its
  optional `docker-process-sandbox-v1` dependency. A host-required boundary cannot
  be removed or weakened through installation settings. This local contract is
  not a mandatory superclass for other sandbox vendors.
- `container/`: the Docker service implementation and immutable image acquisition.
- `mcp/`: MCP connections and discovery. Computer is an optional selected
  dependency: HTTP-only MCP works without it; process transport requires the
  public process contract and its supplier-owned working-directory policy.
  MCP never infers a host Workspace path for a third-party process supplier.
  `mcp/connections.ts` admits configurations and serializes operations;
  each `mcp/resource.ts` owner holds its actual client, transport, catalog
  observations and credential scope. Multiple Tools share that connection.
  Its identity denotes a local connection incarnation, not an upstream session
  ID or an MCP Resource URI. Closing releases access; rediscovery waits for old
  cleanup and requires a new catalog choice. No concrete local Computer import
  or alternate process-launch path is allowed.
- `model-server/`: separately running model infrastructure, operation profiles
  and package construction. Parakeet belongs in the server, not the client adapter.
- `tei/`: optional Hugging Face TEI connection with an installation-owned model
  declaration, finite EmbeddingResource and explicit vector-space compatibility.
  The official SDK implements transport. The server is independently managed;
  no second model loader, service supervisor or vector store is introduced.
- `retained-index/`: optional explicitly populated RetrievalResource. Existing
  Content retains original passages/vectors and State selects one corpus snapshot.
  Independent Recall/indexing libraries call embedding suppliers through Control;
  the index itself performs no inference. See [Recall](../docs/RECALL.md).
- `gemini-media/`: optional finite image/video/music Tools through the official
  Google SDK. Existing component-scoped State retains original provider jobs and
  Usage meters dispatch. It needs no Computer, FFmpeg, workspace or Video Studio.
- `ffmpeg/`: optional finite processing Tools through the selected Computer's
  ProcessResource and its explicitly qualified local Workspace. It needs no
  cloud credential or video agent. Scene choice and revision policy remain with
  consuming routines; no render supervisor or new Resource family is introduced.
- `images/`: `images.convert` writes a resized, converted, compressed, cropped or
  rotated copy of a workspace image through the machine's one image owner,
  `adapters/images/image.ts` (sharp/libvips, in process). Models receive images
  within their connection's bound through `Generation.admit` independently.

Video Studio's separate acquired playback component belongs to its solution
bundle. It borrows Content and contributes a driver to existing Services. The
agent selects the three independent implementations through ordinary preparation
`connections`; these are not another registry or aliases for accepted Targets.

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

### Resource access and payment choices

Keep supported choices in the component's existing configuration schema. Use
ordinary `oneOf` alternatives with clear descriptions such as “Your provider
account”, “Berry account credits” and “Run on this machine” only when the component
actually implements those modes. The shared configuration form already renders
these descriptions and validates the saved choice against the package schema.
Do not add a second machine-wide payer selection or infer a mode from available
keys, URL locality, package names or a failed request.

Provider-key fields retain ordinary Secrets references; OAuth fields use managed
custody and the component's declared connection view. A funded implementation
uses `ComponentHost.accountConnection`, the public Cloud client and explicit
`Tool.metering` account-quota metadata (or its existing model descriptor). Model
providers read the models the Berry account opens from
`ComponentHost.accountModels()`: an installation's selected key is the user's
provider account for every model; without one, models Cloud opens keep their
connections and run on account credits. A missing or failing selected key never
falls back to Cloud.
Control and Usage own machine admission; Cloud Catalog/Ledger own service access
and charging. An owned deployment uses the existing Services and process/container
driver; an external endpoint remains borrowed. These are independent choices,
not three new component families.

An offer grants consumption; it neither installs software nor widens agent Tool
permissions. Show configuration, connection readiness and commercial allowance
at their existing settings/account owners. Reopening is observational. Changing
a payer is an explicit new selection and cannot migrate accepted operations.
Subscription loss must not revoke unrelated eligible local or provider-funded
resources, retained Content or original accounting.

Mail retains its existing correspondence namespace while pinning the selected
resource in State after validated discovery and before retaining a delivery or
admitting input. A credential refusal cannot reserve an empty correspondence
scope. The resource identity captures configured
access and the custody revision; it does not attest which upstream account a key
represents. Reopening unchanged access preserves that scope. A changed resource
cannot adopt its cursor or pending delivery. Historical correspondence records
without a resource pin remain retained and refuse automatic continuation; they
require explicit reconciliation, or a distinct mailbox ID for new correspondence.
Neither choice authorizes replay of an uncertain send. Pending original message
bytes survive a lost input acknowledgement; Endpoint remains the receipt owner.
An explicitly unavailable credential still permits configured address discovery.
That resource refuses provider requests and cannot adopt a later key; configuring
custody and reopening selects a new identity. Only the shared `SecretUnavailable`
condition permits this unavailable-access construction. Storage IO, integrity and
other operational errors propagate instead of being disguised as missing setup.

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
defaults change. `distribution.yaml` advertises implementations and source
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
   contain immutable secret reference IDs, never secret values. Snapshots return
   separate reference IDs, display names, hints and permitted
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

Installed means authorized (2026-10-15), and an agent's grant is computed, not
captured: at each opening, continuation boundary or invocation it is what its
preparation pins plus its optional permissions among the Tools the machine
supplies now (`grant` in `machine/permissions.ts`). A model routine that declares
tools lists its optional ones in `permissions:` and receives them whenever the
machine supplies them; code and a model routine without declared tools act within
the supplied Tools their preparation was granted. A component installed later
therefore reaches existing agents and their conversations without re-preparation
or State writes; removing it removes the grant. Model connections are bound by connection
ID, so a refreshed catalog description keeps preparations and conversations.
Accepted executions retain their original grants and bindings and refuse
unavailable replacements instead of redirecting calls.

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
Its optional `resources`, and those returned by a machine-bound contribution,
project actual supplied owners. A dynamic implementation may expose a getter;
MCP exposes its current connection owners as opening, disconnect and replacement
proceed through their existing lifecycle. Management derives descriptions at read time, validates
supplier/local identities and interface declarations, and reports `resourceError`
if a dynamic description fails. It does not cache a second writable inventory or
grant authority from discovery. A resource description alone establishes neither
connection health nor operation success.
Callable model admission captures and validates the actual model objects once,
including their supplying component and connection IDs. The accepted model
references feed the existing ModelCatalog; subsequent resource observations
cannot add, replace or remove those callable bindings. This typed admission
snapshot is local to the attachment, not another resource inventory.
Ordinary bindings, scoped bindings, machine-bound contributions, provider
inventories and connection methods are captured at admission as well. Publishing
uses those accepted callable snapshots; reading a later getter cannot change them.
Channel/driver lists, environment values and view declarations use the same
capture boundary. The component's private mutable operational state remains with
its original owner.

A provider's ID is its supplying component installation ID. Its validated
inventory and captured connection method supply the existing ModelCatalog.
Management reads the catalog's actual resource owners alongside current resource
contributions, so provider-created model connections are visible too. The same
object already contributed by a package, such as finite ASR, is shown once.
Distinct owners claiming the same local resource ID remain an observation error;
discovery cannot substitute a different object behind an accepted model binding.
Late machine access is scoped through BindingContext. It is not a security
sandbox for trusted host code.

The catalog can contain competing implementations. Activation rejects conflicts
in actual binding, driver, provider, channel and environment identities before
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
Each `ProfileCapability.value` supplies exactly the declared instance-prefixed
Binding or ModelOperationResource and is captured once. Optional profile
`resources` describe additional live owners; they never implicitly export a model
capability. A model intended for invocation must be the value of its own declared
capability.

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

Host module capability names may be exact global identities, including directly
supplied ModelOperationResource connection IDs. ModelProvider descriptions retain
their separate explicit catalog contract and require no duplicate per-model
capability list. Declarative profile
capabilities are instance-prefixed. Conflicting active owners fail admission; a
new vendor never silently replaces another implementation. A host class can bind
other host-class dependencies. It cannot currently depend on a later Services-backed
profile instance; that unsupported graph is refused. Profile instances may depend
on already admitted implementations. No second manager or service supervisor exists.

A host package that supports several installations may declare
`capabilities: ['{id}.read']`. The exact leading `{id}.` prefix resolves to the
installation ID; its implementation must return that same binding, for example
`first.read`. Arbitrary template expressions and implicit aliases are unsupported.
The pure `machine/component-capabilities.ts` projection is shared by admission,
change review, unavailable-capability reporting and the settings permission UI.
Final names and expansion collisions are validated before selection changes State.
`tests/component-capabilities.test.ts` exercises an independently acquired host
package with two installations, separate resources and grants, and removal of one
without removing or changing the other.

Optional views identify a contributed HostChannel through their existing
`resource` selector and a supported renderer profile. The selector is not a
runtime Resource identity. Current clients render browser and JSON observation views. Unsupported optional views are
visible as unavailable; they do not grant an application surface's authority.
Headless component execution does not need a renderer.

## Verification and remaining boundaries

The focused Mail/MCP slice is exercised by `tests/mail.test.ts` and
`tests/mcp.test.ts`: resource ownership, unchanged access on reopening, refusal
after credential replacement, retained input after lost acknowledgement, scoped
MCP cleanup, joined process startup/shutdown and no uncertain-effect replay.
`tests/computer-resource.test.ts` covers the local directory policy and borrowed
Workspace lifetime. Controlled HTTP fixtures and local stdio establish these
contracts, not upstream account attestation, live Resend quality or complete
working-tree acceptance.

Provider descriptions enter ModelCatalog only through activated contributions.
The distribution has no separate provider registry. Assemblies may set model
preference; packages determine supply and permissions determine access. Installing
an independent provider needs no central model row or vendor branch. Two instances
of the same shipped provider use separate connection namespaces and credential
destinations. `tests/provider-components.test.ts` exercises acquired provider
code, two agents, replacement/removal, preserved outcomes and separate accounts.
`tests/components.test.ts` also witnesses one-time admission of changing
contribution getters, preserved Tool/connection methods after mutation, provider
supplier refusal with healthy peers retained, and catalog-derived observations
without duplicating directly supplied model resources.
These controlled checks do not establish external account continuity or real
supplier compatibility. Catalogs currently use packaged, dated descriptions;
automatic discovery remains undelivered. The later completed connection/accounting
slice separates execution identity from price/source/date and pins dispatch
tariffs; it does not implement a live price-refresh service or commercial settlement.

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
classification have published model connections; finite PCM transcription and
text embeddings have separate operation contracts. Bounded sessions retain their
own documented profiles. Other audio/media operations require their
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

The dated configuration follow-up passed the full check (1,108 passing tests, five
infrastructure skips), followed by 47 targeted assembly/configuration checks.
Packaged configuration, settings and retained-agent upgrade passed on artifact
`c2f3f10dea82092c599c911cda7d35affb4ea3883e1799f3af1b41c7ec0743eb`
at `/tmp/berry-eval-XFdpIA`, `/tmp/berry-eval-nniTSd` and `/tmp/berry-eval-rd0VwT`.
That artifact was delivered in `C:\Berry` during the recorded configuration journey. A later source fix pins Tailwind input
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
one credential management page and uses the `secrets` HostChannel. Components keeps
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
The former host-global custody path, worker vault reconstruction and offline CLI
writer have been removed; the installed vault uses this shared contract. Trusted host modules remain unsandboxed.

An explicit `credentials` field with `managed: true` may receive
`ComponentHost.credentials`. This narrowly scoped capability delegates creation
and replacement to the same Secrets owner. Human setup selects an observed
writable store. Replacement checks both the value version and store revision,
preserves destination grants and metadata, and never recreates a removed value.
Ordinary consumer fields and `secretUses` wildcard declarations do not grant
mutation. Storage implementations still own encryption and atomic writes.

Berry Account is a built-in integration owned by `composition/cloud-account.ts`.
It implements ModelProvider and supplies Cloud model resources through ordinary
catalog admission; it is not an installed `berry/cloud@1` component. Account
enrollment, retained profile observations and credential references use existing
State and Secrets. Model capability, account funding and machine permission
remain independent checks. The account contract owns the detailed discovery,
activation and remote recovery rules.
See [Cloud account connection](../composition/CLOUD_ACCOUNT.md) for its authority, recovery and
acceptance boundaries. Cloud funding and provider execution stay outside the
machine's credential owner.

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
`machine.secret.list` Tool contract still publishes that reference in its `name` field,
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
it is not a second managed credential store. Model resources capture a revision
and recheck current destination grants before dispatch; rotation requires a new
resource construction. Processes resolve credentials once at launch. Search,
Mail, MCP and transcription also pin access revisions; their focused witnesses
do not prove upstream account continuity or interchangeable account rotation.
No local change revokes a remote request already sent.

The Secrets refactor passed the common check (1,136 tests, five skips), the browser
settings journey and the packaged Windows component journey. The latter verifies
OS-wrapped key custody and shared contextual key entry without external provider
calls. Manifest `e6f34bd3752a5ecda7f70d92968d23633256bb529f79374663534c665a1ea733`
was delivered to `C:\Berry`: 62 changed files verified, two retired. Machine identity,
generation, credential metadata and existing component statuses were preserved;
Berry Vault became a ready managed installation and the raw master-key file was
removed only after successful protected reopening.

The earlier Resend revision 2 exposed mailbox identity, address and custody name.
Its bounded revision-1 migration is retired with that implementation. Revision 3
changes receiving authority and requires ordinary explicit component update; it
does not convert old inbox cursors or rebind retained work. MCP revision 2 preserves the selected Computer dependency while allowing HTTP-only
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

The public SDK exports Resource and specialized ProcessResource, MailResource,
SearchResource, SecretStore, BrowserResource and model operation families.
Resource captures `(component, id, identity)` in its constructor. Implementations
inherit those getters instead of assigning public identity fields. Specialized
constructors may derive the values from their validated descriptor or reference;
they retain their operation and lifecycle contracts independently.
ProcessResource additionally captures its execution version as the fourth
constructor argument. Direct launch belongs to ProcessExecutor; a durable-only
implementation supplies its own/attach role without a rejecting start stub.
A model provider's connect returns the concrete resource,
whose implementation owns the SDK client, immutable descriptor and captured
access identity. The catalog derives selection and authorized, metered bindings
from that owner; old descriptor/operation connection records are not accepted.
ModelResource does not impose finite Tool methods: those belong to its
GenerationResource, ClassificationResource and TranscriptionResource specializations. The SDK also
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
even browser.close disconnects without requesting closure of external pages or
the browser service. Explicit browser.tabs close targets a particular tab.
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
The SDK exports actual supported families; concrete MCP session and Docker
implementation owners do not require artificial universal base classes.
Each opened-use handle and pure Tool must retain its own semantics rather than
inherit Resource solely to populate this projection.


## Computer and sandbox extraction witness (2026-10-05)

This bounded Gate 1C slice uses the public ProcessResource family and the actual
LocalComputerResource implementation. The old `computer/computer.ts` owner is
removed, with no ComputerResource alias or forwarding execution object. Command
Tools, persistent services, PTY views and MCP process transport keep their
existing operation boundaries. Processes remains the command-session collaborator;
ProcessOwners owns authenticated worker access and its observation journal.
Neither becomes another machine scheduler or service-intent store.

LocalComputerComponent releases its command sessions and refuses new launches
when closed. It does not close the borrowed host Workspace. Service handles and
persistent workers retain their existing lifetimes; Services remains responsible
for admitted service intent. File/retained-directory bindings continue to use the
shared Workspace's original version and Content access.

The local process binding now captures its supplying installation, environment,
credential namespace, sandbox scope, absolute owner-journal location and workspace
version. Sandbox scope includes installation, configuration, workspace and Docker
client environment. These are configuration-scope identities, not physical host
or daemon-incarnation attestations. Historical bindings that omitted these scopes
are not accepted as aliases. Existing evidence is retained; a different scope
cannot adopt an earlier process or silently become a new accepted binding.

Docker context resolution is a bounded, once-per-owner observation. The selected
local socket/pipe is carried explicitly into every CLI command, attached process
and separate sandbox owner. Changing the CLI's default or named context cannot
redirect an opened use. Container service receipts additionally retain that
endpoint; recovery refuses changed or missing route evidence before inspecting
or removing the original object. The socket address is not daemon attestation.
Older receipts remain retained and unconfirmed rather than acquiring guessed
endpoints. These concrete local drivers do not establish a local-only Resource
or service contract; an independent remote driver can implement its own scope.

Sandbox creation must return an exact container ID before start or removal can
use it. A generated name is only a diagnostic locator. Missing creation identity
or failed cleanup retains uncertainty and occupied capacity; repeated close
observes the same cleanup result. A persistent worker records `unknown` and
cleanup failure even when no ProcessHandle was obtained, preserving captured
program data. A proven refusal before any owner existed releases its unused
capacity through the existing ownership evidence.

The isolated focused run passed **57 tests**, with one explicit real-Docker test
skipped because `BERRY_TEST_SANDBOX_IMAGE` was unset. After the final journal-state
correction, all **nine** process-ownership tests passed again. The witness covers
resource scope changes, borrowed-workspace cleanup, command and PTY behavior,
service connections, lost sandbox creation identity, cleanup failure, concurrent
close and persistent uncertainty before process-handle creation. It does not
certify real Docker enforcement, Windows delivery, arbitrary remote process
providers or completion of the other Gate 1C families. Common type/architecture
checks belong to the integrated gate, not these focused results.
