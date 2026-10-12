# MCP connections and provider authorization

The generic component supplies `<installation>.gateway` for `servers`, `list`,
`describe` and `call`, and a separately granted `<installation>.manage` for
`connect` and `disconnect`. Both use the same connection owner, queues and
original-operation evidence. Ordinary task access and configured scoped views
cannot admit connection administration. The default Assistant receives the
gateway; management requires explicit selection and the host's connection policy.

Each action has a closed schema with its required fields. `describe` requires
the server, exact catalog and Tool name; `call` additionally requires complete
JSON object text in `arguments`. This text boundary preserves foreign `$ref`
members as provider data. Malformed or mixed action fields refuse before opening
a process, contacting a provider or claiming an operation. A gateway recovery
cannot be used to replay connection management. Two installed MCP components
have distinct names; provider-label encoding belongs to the native model owner.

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

## Connection and authorization contract

MCP uses the existing Control retry contract. Transient
discovery failures (connection loss, interrupted response body, request timeout,
HTTP 408/429/5xx and rejected OAuth access) return trusted top-level retry metadata.
Control alone owns delays, bounded attempts, shared allowance, deadline,
cancellation and retained failed outcomes. `Retry-After` is honored within the
existing finite range. Permanent HTTP denials, invalid schemas, changed credentials
and unsupported contracts do not become retryable.

Configured stateless HTTP access can initialize again, including after machine
restart. Its catalog token pins the supplying installation, configuration,
original OAuth grant/static credential revisions, implementation and complete
Tool contracts. It excludes the replaceable local connection UUID. An explicit
HTTP session ID still participates in the token; replacement of a stateful
session requires a fresh caller choice. A live stdio connection can retry safe
discovery, but restarting a process or a dynamic connection is not inferred from
a lost request. Binding identity includes these access semantics; accepted Targets are never
aliased to changed implementations. The component has one current implementation.

Before `tools/call`, scoped State admits a unique dispatch claim under the
original Control operation ID. Content retains the returned result, and State
retains its reference. Recovery returns that result without opening a connection.
A missing claim proves that this implementation had not sent the Tool. An
unresolved claim fences effect replay, including after restart; lost State
acknowledgements can confirm only their exact nonce and value. Competing owners
cannot mistake each other's accepted claims for their own. Cancellation aborts
the actual HTTP request as well as the SDK waiter. This does not cancel a job
already accepted by the provider.

Concrete supplying components may qualify specific read-only provider Tools
for safe repetition through the same Control path. That policy is part of the
binding version, supplied by trusted implementation code, and cannot be set by
an agent or inferred from remote annotations/error text. MCP contains no vendor
names. Unknown effects, generation, purchases and arbitrary MCP calls never
gain replay permission from a network/HTTP error. Receipt loss without a provider
idempotency or original-operation recovery contract remains an unknown outcome;
it does not disable later independent operations.

`tests/mcp-recovery.test.ts` exercises the actual SDK HTTP transport, ordinary
Control and persistent machine State/Content, including request/body loss,
backoff exhaustion, retained waits, restart, original results, competing claims,
lost storage acknowledgements and cancellation. `tests/resource-retry.test.ts`
qualifies the same Control mechanism for local resources. This is bounded fault
coverage, not an availability guarantee for arbitrary providers.

The 2026-10-10 isolated live qualification retained thirteen real Higgsfield
probes, one quoted image submission, its decoded output and a previously created
video. Reopening preserved every original call and both file digests. An
independent audit of the sealed History confirmed one paid submission and the
0.5-credit balance change. The controlled faults and the live provider journey
are separate evidence; no paid provider fault was injected. Original failed
trials and setup failures remain in
`artifacts/resource-access-recovery-2026-10-10/qualification.json`. This does not
qualify the full provider catalog, desktop delivery or long-term availability.
After integrating the subsequent assembly/Secrets opening refactor, eighty
focused tests and both typechecks passed. A fresh machine then passed eight real
read/download probes, preserved the same media digests across restart and left
the provider balance unchanged. The paid-witness MCP/provider implementation
files remained identical; the evidence records both source snapshots separately.

The canonical component supplies bounded catalog summaries, text search, cursor pages and `describe`
for one complete original Tool schema. The complete discovered catalog still owns
its token, schema validation and permission intersection. Pages are projections,
not a second registry. Defaults are 16 summaries, at most 32 per page, with a
64 KiB page bound. A cursor is tied to the original catalog and search; a changed
catalog refuses old pages, descriptions and calls. Superseded full-catalog mode
and component subclasses are removed; configured providers share this one contract.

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
exclusion. The packaged evaluation is `resource-authorization`; its observer
follows a controlled browser handoff without opening a user's browser profile.
Real-provider OAuth compatibility, OS browser launch and upstream commercial
rights remain separate gates. No real provider account or paid request is used.

The public component observation reads `MCPConnections.observe` without opening
a connection. It reports configured IDs, transport, retained transport state,
provider Tool policy and the original OAuth owner's public observation. Saved
`ready` authorization does not certify current token validity, provider health,
quota or an agent's permission. Static credential values and configuration are
not read or published; their authorization remains unobserved. This is the same
component observation consumed by management and the machine reader. Discovery
still requires an ordinary granted MCP Tool; status reads do not call `list`.

Discovery admits at most 1,024 Tools, 32 pages and a 1 MiB complete catalog. These
are protocol bounds independent of the provider. The complete original schemas,
connection identity and permitted names still determine the catalog token; a large
catalog cannot broaden the configured Tool policy. Per-response HTTP bytes and
the original finite operation lifetime remain bounded independently.
