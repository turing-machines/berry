# MCP connections and provider authorization

## Implementation boundary

This directory contains the reusable MCP connection/authorization implementation
and the optional generic MCP Connections component for user-configured servers.
It must not contain vendor components, fixed provider endpoints, account presets,
provider-specific OAuth scopes or branches on vendor names. Concrete integrations
belong in their own component directories and may reuse `MCPConnections` and
`mcpAuthorization`; they do not require an installed generic MCP component.
The generic implementation must not import its concrete consumers. Configuration
comes from the supplying component, while the existing protocol, custody and
execution owners retain their responsibilities.

## Supported protocol profile

The generic client and ACP scoped server use the official TypeScript SDK v2 for
MCP `2026-07-28` and its supported initialization-based predecessors, including
`2025-11-25`. HTTP and stdio negotiate through that SDK. Custom Services stdio
probes the same admitted process; it never starts a disposable second process.
The scoped HTTP server retains its legacy session for cancellation and uses the
SDK's modern request handler with the same captured Tool definitions and parent.

This is the Tools profile: discovery, complete bounded pagination, exact Tool
calls, original foreign schemas, text/image/audio/embedded-resource/link content,
structured output, protocol errors, deadlines, cancellation and catalog changes.
Modern metadata and parameter headers, version errors and result discriminators
belong to the SDK. Configured provider headers cannot override protocol framing.
The connection keeps its own catalog and bypasses the SDK response cache.
Modern response TTLs govern reuse before dispatch; passive native selections
remain observations of an exact contract, which dispatch revalidates as needed.

Legacy SSE observations have their connection lifetime, separately from finite
calls. Modern `subscriptions/listen` uses the same catalog invalidation handler
and explicitly reopens after its original stream ends. Bounded periodic discovery
also covers stateless peers and unavailable notifications. An observation failure
does not authorize repeating an effect or replacing an accepted Target.

Client sampling, roots and elicitation are not advertised. Server prompts,
resource discovery/read/subscription are not exposed by this Tools profile.
Negotiated 2025 Tasks retain their original receipt in the existing operation
State, release dispatch ordering after durable acceptance, and recover through
SDK status/result requests without resubmission. The redesigned 2026 Tasks
extension is not advertised; its different wire format is not treated as a
2025 receipt. Required task execution without negotiated support refuses before
dispatch. An `input_required`
response is retained and reported as incomplete without an automatic continuation.
Remote MCP Apps are not advertised by this connection. Berry's separately
negotiated packaged MCP App surface retains its existing UI owner, sandbox and
publications; a Tool's resource link does not implicitly publish or fetch an app.
The fixed Playwright integration keeps its separately pinned SDK v1 peer and
its browser owner. These are explicit capability boundaries, not claims to have
implemented every optional MCP extension.

Tool responses project into native Content parts. Images and audio reach the
model as media, rather than serialized base64 prose. The complete received
SDK-decoded result is retained by the original operation receipt as encoded
Content, preserving foreign metadata, annotations and invalid output. The shared
Content presenter excludes private `_meta` and opaque continuation state from
model input; it does not publish a model-readable reference to that private
receipt. Projection performs no network IO; eligible HTTPS resource links become
native URL parts for the existing Content consumers. Scoped ACP preserves media
on the reverse path.

Protocol references: [versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning),
[transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports),
and [SDK compatibility](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions).

## Connection and authorization contract

MCP uses the existing Control retry contract. Transient
discovery failures (connection loss, interrupted response body, request timeout,
HTTP 408/429/5xx and rejected OAuth access) return trusted top-level retry metadata.
Control alone owns delays, bounded attempts, shared allowance, deadline,
cancellation and retained failed outcomes. `Retry-After` is honored within the
existing finite range. Permanent HTTP denials, invalid schemas, changed credentials
and unsupported contracts do not become retryable.

Configured connections initialize and discover at component activation. A local
catalog is shared by agent reads and calls, with coalesced refresh, MCP
`notifications/tools/list_changed` invalidation and a finite freshness bound.
Native captures the ready permitted operation schemas directly before each model
decision; the model calls business operations without discovery choreography.
Code and session routines use the same admitted Tool catalog. Code calls
`tools[name](args)` and can inspect its invocation snapshot with `context.catalog()`.
No executable schema loader or JSON-string call wrapper remains.
Catalog discovery does not choose execution policy. Ordinary selected operations
join their native call batch; explicit authored async connections retain
background semantics. Catalog output connects through the caller's existing Port
only when that caller declares output. These are native catalog rules, independent
of MCP or a concrete supplier.
`<installation>.gateway` supplies the locally captured operation catalog.
`<installation>.manage` is its separately granted connection management Tool.

Program identity captures explicitly authored dependencies. Each invocation records
its exact admitted operation contracts; an unused supplier version cannot invalidate
the entire preparation.
A later account connection therefore needs no new agent preparation. Each selected
operation becomes an exact Tool Target under that same supplier grant. An accepted
model request retains its original catalog snapshot; code replay retains its
trusted read receipt. Later catalog changes affect only subsequent decisions.
Compaction, restart and nested calls do not widen authority. Foreign JSON Schema
has its own document/reference namespace and is validated before provider effects.

An operation token pins its supplying installation, configuration, original OAuth
grant/static credential revisions, server implementation and that Tool's complete
contract. Unrelated catalog changes do not invalidate it. Configured connections
exclude replaceable local UUIDs; an explicit HTTP session still participates.
Dynamic connections retain session identity and are not automatically restored.
Accepted Targets and effect receipts are never aliased to replacement contracts.

Stdio uses Services' existing process driver and exact exclusive IO lease. Enabled
configured servers are services: they retain running intent, restart after a
failure and after a host restart, with Services' bounded backoff. A connection
opened by one call is a temporary use that is never restarted. Unknown
termination never starts a duplicate.
The protocol closes stdin first, allows a finite exit grace period, then joins the
same process owner using its ordinary terminate/kill cleanup. A new process gets
a new incarnation, initializes and reloads schemas without replaying provider work.
A packaged component uses profile `mcp` with explicit `http` or `stdio` transport;
stdio refers to its declared component service rather than launching another copy.
The removed `mcp.http.v1` profile has no compatibility alias.

Services atomically admits exclusive IO and, when a protocol cannot resume a
recovered session, joins the original incarnation before replacement. The MCP
transport consumes that exact use. Catalog `refresh` has the same meaning through
the Tool and management channel and does not replace a process. Credential/session
replacement uses `reconnect`; service notifications do not replace an already
connected session for the same incarnation.

Before `tools/call`, scoped State admits a unique dispatch claim under the
original Control operation ID. Content retains the returned result, and State
retains its reference. Recovery returns that result without opening a connection.
A missing claim proves that this implementation had not sent the Tool. An
unresolved claim fences effect replay, including after restart; lost State
acknowledgements can confirm only their exact nonce and value. Competing owners
cannot mistake each other's accepted claims for their own. Cancellation aborts
the actual HTTP request as well as the SDK waiter. This does not cancel a job
already accepted by the provider.

Negotiated [MCP Tasks](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks)
extend this same operation receipt. A Tool declaring optional/required task support
uses the SDK task request only when the server advertises it. The original task
receipt is saved before observation; a recovered call queries that task, never
submits another effect. Protocol polling honors `pollInterval`, uses cancellable
waits and returns the original result for every terminal state. Control owns the
logical call's deadline, retry allowance and cancellation; individual protocol
requests keep transport deadlines. Durable task acceptance releases server dispatch
ordering without releasing logical capacity or the owner's joined lifetime.
Aborting observation does not claim that the remote task was cancelled. Servers
without Tasks keep ordinary Tool semantics: application-specific job receipts need
their documented completion operation, chosen by the authored workflow. Arbitrary
JSON fields or prose never define a second task protocol.

Original replies and task receipts are opaque protocol JSON in existing scoped
State/Content, so foreign `$ref` fields cannot create machine graph edges. The
model/Port projection maps MCP media and resource links to common typed Content.
Only HTTPS links without credentials become remote attachments; embedded resources
retain their bytes. `_meta` stays outside model context, and content `audience`
separately controls model visibility and public attachment emission. Completed
media is delivered through the Tool's original output Port, including replay.
The shared client viewer needs no MCP-specific path. Model adapters preserve
unsupported completed media as explicit retained evidence, including async
notifications and portable history, rather than aborting the next inference.

[MCP Apps visibility](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
is enforced for agent catalogs and dispatch. App-only operations are not offered
to models. This connection owner does not mount remote provider widgets or claim
the Apps extension capability. Its result projection explicitly reports that fact;
a provider's mention of a widget is not publication evidence. Existing authored
MCP Apps publications remain under UIHost. Public typed attachments and the standard
text fallback do not require a remote widget.

Concrete supplying components may qualify specific read-only provider Tools
for safe repetition through the same Control path. That policy is part of the
binding version, supplied by trusted implementation code, and cannot be set by
an agent or inferred from remote annotations/error text. MCP contains no vendor
names. Unknown effects, generation, purchases and arbitrary MCP calls never
gain replay permission from a network/HTTP error. Receipt loss without a provider
idempotency or original-operation recovery contract remains an unknown outcome;
it does not disable later independent operations.

`tests/mcp-recovery.test.ts` exercises the actual SDK HTTP transport, ordinary
Control and persistent machine State/Content, including transient pre-dispatch faults, restart, original results,
lost storage acknowledgements and uncertain effects. Resident lifecycle and
exclusive IO are covered by `tests/services-resident.test.ts`. `tests/resource-retry.test.ts`
qualifies the same Control mechanism for local resources. This is bounded fault
coverage, not an availability guarantee for arbitrary providers.

The 2026-10-10 isolated live qualification retained thirteen real Higgsfield
probes, one quoted image submission, its decoded output and a previously created
video. Reopening preserved every original call and both file digests. An
independent audit of the sealed History confirmed one paid submission and the
0.5-credit balance change. The controlled faults and the live provider journey
are separate evidence; no paid provider fault was injected. This does not
qualify the full provider catalog, desktop delivery or long-term availability.
After integrating the subsequent assembly/Secrets opening refactor, eighty
focused tests and both typechecks passed. A fresh machine then passed eight real
read/download probes, preserved the same media digests across restart and left
the provider balance unchanged. The paid-witness MCP/provider implementation
files remained identical; the evidence records both source snapshots separately.

The shared reader returns pages of sixteen operation summaries and the original
schema for an exact selected operation. These are projections of the component's
catalog, not another registry. Only qualified independent reads overlap; writes
form barriers with both reads and writes. Admission is bounded to eight operations,
and cancellation belongs to each request rather than a shared connection signal.

Concrete components can declare an explicit credential-export decoder and original
public OAuth client. The same host connection view then offers an import form.
Normalized tokens are admitted by the shared OAuth client directly into managed
Secrets, using the observed credential version; values never enter agent input,
History or saved UI drafts. Import creates a new grant; token refresh keeps it.
A lost import response cannot overwrite a later rotation with the original export.
The host channel captures the original command and reviewed version before
resource discovery. OAuth captures import tokens, expiry, selected custody and
callback parameters before queueing; later caller mutation cannot redirect a
pending operation or replace its reviewed grant.
Provider-specific formats, client IDs and scopes belong to their own components.
An imported credential must have one refresh owner; running two clients with a
copied rotating refresh token is not a supported shared-session contract. No new
credential store, automatic account fallback or resource-call replay is added.

MCP supplies resources through existing component contributions and scoped
Control Tools. Configured HTTP OAuth uses managed credential custody. Host-managed
configuration and agent-created connections have different authority, so their
schemas remain separate. Publishing this component does not select it, grant
operations or alias an earlier retained Target.

An HTTP server can declare `authorization: {secret, issuer, clientId?, scopes}`.
`secret` names a managed Secrets reference; it never contains a token. Supply
`clientId` when the provider requires a registered public client. Otherwise its
advertised dynamic client registration is used. Authorization headers and OAuth
cannot be configured together. Agent-created connections cannot initiate login
or declare their own managed credentials.

The installation contributes its ordinary **Resource connections** view through
HostChannel. Opening it reads metadata only. Explicit connect discovers the
protected resource, checks the selected issuer, prepares S256 PKCE and offers a
browser link. The public callback verifies the original connection, state,
deadline and issuer before one code exchange. Other machine routes still require
ordinary authorization. Callback responses never echo codes or private errors.
Direct machine HTTP is the implemented callback route; hosted relay and mobile
redirect delivery require their own qualification.

`adapters/oauth/client.ts` uses the pinned official MCP SDK protocol functions.
Its one encrypted Secrets record retains the grant, pending exchange and token
rotation. It has no State copy, account registry or background refresh service.
Configuration, subscriptions, History and exports contain no token, verifier or
private client credential. Existing custody limits apply. Multiple configured
connections use separate exact references and grants.

A resource captures a grant identity. Refresh rotates its token within that
grant; reconnect creates a different grant and refuses use through the old
resource. Opaque token continuity means continuity of this selected grant, not
independent attestation of an upstream account subject. Expired access can
refresh once before a new use. Exchange/refresh intent is saved before its POST;
an uncertain response requires explicit reconnect, including after restart.
Each pending exchange also carries its own intent nonce. Independent reconstructed
owners therefore cannot mistake another owner's saved refresh for their own lost
custody acknowledgment; only one CAS winner may send it.
The live owner reports its own in-flight exchange/refresh as `pending`, matching
the exact intent nonce. A reconstructed owner reports that unresolved intent as
`reconnect`; observation never retries it. This keeps a callback's active exchange
distinct from abandoned work without adding another durable grant owner.
HTTP 401 invalidates access for the next use and does not replay the original
MCP effect. SDK transport auth retries are disabled. Local disconnect removes
the usable tokens; it does not claim provider-side revocation or undo sent work.

Controlled tests use actual SDK HTTP and the machine's real vault, assembly and
callback route. They cover concurrent refresh, lost custody/refresh replies,
issuer/scope refusal, two independent connections, old-grant refusal and secret
exclusion. The packaged evaluation is `resource-discovery` in
`evals/suites/mcp-protocol.json`; its observer follows a controlled browser
handoff without opening a user's browser profile.
Real-provider OAuth compatibility, OS browser launch and upstream commercial
rights remain separate gates. No real provider account or paid request is used.

The public component observation reads `MCPConnections.observe` without opening
a connection. It reports configured IDs, transport, retained transport state,
provider Tool policy and the original OAuth owner's public observation. Saved
`ready` authorization does not certify current token validity, provider health,
quota or an agent's permission. Static credential values and configuration are
not read or published; their authorization remains unobserved. This is the same
component observation consumed by management and the machine reader. Activation owns discovery; observations and local schema reads do not issue provider calls.

Discovery admits at most 1,024 Tools, 32 pages and a 1 MiB complete catalog. These
are protocol bounds independent of the provider. The complete original schemas,
connection identity and permitted names determine each selected operation contract; a large
catalog cannot broaden the configured Tool policy. Per-response HTTP bytes and
the original finite operation lifetime remain bounded independently.
