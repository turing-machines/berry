# Higgsfield access

Two separate provider products use existing Berry component/resource contracts.
Neither installs Video Studio, grants an agent Tools, changes old preparations,
or falls back to another payer when access fails.

## Website account: `berry/higgsfield@2`

The component uses the shared recoverable MCP implementation. Discovery and
the verified read operations `balance`, `job_status`, `show_generation_by_ids`,
`transactions`, `models_explore`, `list_workspaces`, `list_voices`,
`get_preferences`, `animation_actions`, `apps_search` and `apps_describe` can
request bounded Control retries after transient transport failures. This vendor
qualification stays in this component, participates in the binding identity and
grants no Tool permissions. Generation, workspace selection, uploads, purchases
and marketplace execution are not qualified for replay. Original dispatch and
replies use scoped State/Content. The current component has one implementation. Changed binding identities require
ordinary agent preparation; accepted Targets and recorded work are not rewritten.

The final 2026-10-10 recovery witness used an isolated ordinary machine to make
one GPT Image 2.5 Flare image after its 0.5-credit quote, read the original Kling
video job, retain/decode both files and reopen without repeated calls. All
thirteen probes passed; an independent sealed-History audit confirmed the single
submission and exact balance decrease. Its source and thermal evidence are in
`artifacts/resource-access-recovery-2026-10-10/qualification.json`. The video was
not regenerated, and this is not a full Video Studio or entire-catalog test.

The subsequent expanded live trial retained 75 completed probes across 24
provider tools, including 19 not called in the earlier tool trial. Local
`media_upload` → ordinary Computer `computer.exec` PUT → `media_confirm` → `show_medias`
passed, and the downloaded upload matched the original bytes. URL import,
presets/workflow readers and original-settings reads also passed. The provider
reported the original outpaint and SAM 3 3D jobs completed after a combined
3-credit debit. Their output download/validation and post-work restart were
not completed: the host cancelled the trial at an observed 103 C. No paid work
was replayed, and the separate batch trial was cancelled before admission.
The original report remains `interrupted`. A richer reframe cost request failed
although its minimal quote succeeded; the Marketplace word-reel job failed with
`invalid_output_duration`, despite a successful MCP status read. Video analysis
was last observed queued. See
`artifacts/higgsfield-more-tools-2026-10-10/qualification.json`; these observations
do not qualify full-tool stability, all provider models or the user's desktop.

The explicitly authorized follow-up completed its restart and sealed History
checks. The original outpaint file decoded at 3168×1344; the original SAM 3 GLB
passed Khronos glTF Validator with zero errors and warnings. Its first bounded
curl read stopped early; a range read finished that same file, without another
generation. The initial partial-file validation failure remains retained. Two
new GPT Image 2.5 Flare batch images decoded and survived restart for an observed
one-credit debit. Reframe quotes with duration `3.041667` failed both with and
without media, while both corresponding four-second quotes passed. The published
schema accepts fractional seconds; Berry does not silently round that input.
The second Marketplace word-reel render again reported `invalid_output_duration`.
The original video analysis remained queued after more than forty minutes.

The first audio batch lost its reply after dispatch; subsequent reads and image
downloads still worked. Its outcome remains unknown: no matching jobs or debit
were observed, but those reads do not prove nonacceptance. A distinct audio batch
with new text subsequently passed all 27 probes, including two retained/decoded
24-kHz stereo WAVs (3.03025 and 4.8 seconds), a 0.7-credit debit and inert restart.
No uncertain batch was resubmitted. The failed 60-probe follow-up and the passing
audio diagnostic are retained separately under
`artifacts/higgsfield-more-tools-2026-10-10/{retry,audio-recovery}/qualification.json`.
Neither success erases the original failure or establishes its transport cause.
The evaluation's optional `observeHTTP` records bounded response evidence for
up to eight selected Tool names; it records no request headers, request bodies or
OAuth traffic and changes no production resource contract. An aborted SSE tail
after a consumed reply is recorded separately from the completed Tool outcome.

The vendor-specific component is implemented in [`component.ts`](component.ts).
It owns the provider endpoint, issuer, scopes, package configuration and presentation.
It reuses the shared MCP/OAuth implementation and pinned official MCP SDK without
depending on an installed generic MCP component. Vendor policy stays here; the
[MCP implementation boundary](../mcp/README.md#implementation-boundary) is generic.
There is no second token store, callback server, retry manager or model inventory.
One component supports browser OAuth and explicit CLI credential import; these
are configured access methods, not separate generations of the component class.

Select **Higgsfield** in component settings. Its configuration contains the managed
credential **name**, not a token, and eligible provider Tool names. The default
`tools: []` permits discovery only. Choose explicit Tool names, or `['*']` for all
provider Tools, before granting the resulting `<installation>.mcp` connection to
an agent. Each additional account needs its own credential name. Open
**Higgsfield account**, choose **Connect account**, then **Continue in browser**.
The ordinary Resource connections UI follows the current Berry theme.

The fixed resource is `https://mcp.higgsfield.ai/mcp`; its advertised PKCE issuer
is `https://clerk.higgsfield.ai`. Scopes are `openid email offline_access`.
Explicit connect performs resource discovery and public-client registration;
opening/reopening the view does neither. Credentials stay in managed Secrets.
The provider's OAuth grant does not grant machine or agent operations.

Revision 2 retains browser OAuth and adds `authentication: cli` for an explicit
import of the official CLI's `credentials.json` (`auth_version: 2`). Choose a new
managed credential name for a different method/account, then open **Higgsfield
account** and paste the JSON into **Import Higgsfield CLI credentials**. The
shared OAuth owner retains and refreshes it through Secrets; the CLI executable
is not required by the Berry component. Do not continue using the copied export
in another refresh owner. The input is transient and is cleared on submission.
The supplied expiry is absolute Unix seconds, not a new lifetime starting at import.
The original CLI public client/scopes are declared in this component, never MCP.
The importer refuses other versions, extra endpoints and client overrides.

The CLI v1.1.26 release and checksum were inspected on 2026-10-10. Its login uses
the same Clerk issuer, public client `sRGCQJvvJkPrrtRj` and scopes
`email profile offline_access user:org:read`. Real CLI refresh and MCP discovery
with that access token succeeded. This does not by itself qualify Berry refresh
against that provider, a paid operation, or another CLI credential version.
[Official CLI](https://github.com/higgsfield-ai/cli).

Revision 2 also uses bounded catalog discovery: list/search summaries, then
`describe` the chosen Tool before calling it. Removed selections are not silently
upgraded, and their recorded work remains unchanged.
Account readiness, selected workspace, available credits and permitted Tools are
separate observations. Use the provider's current workspace/balance operations;
never infer a payer from a token name or silently select another account.
The current MCP `select_workspace` contract changes a provider-side selection
shared across sessions and clients. This connection does not establish a per-call
workspace pin or protect that selection from another client. A task must identify
its authorized payer before spending; discovery-only access cannot select one.

Website credits fund MCP calls. Website Unlimited/free-generation benefits do not
apply to automation. Website login is not a developer API credential. The provider
supplies the current tool catalog after login; Berry does not pretend that its
catalog equals the developer API catalog. Discovery does not dispatch generation.
Lost effect responses are not automatically replayed. See the
[MCP contract](../mcp/README.md) for refresh, reconnect and exact-grant boundaries.

### Agent operation path

An OAuth connection alone is not the callable workflow. The machine configuration
must select eligible provider Tools and grant `<installation>.mcp`; a new or
explicitly reviewed agent preparation must capture that permission. `tools: []`
continues to mean discovery only. Do not silently rewrite that saved policy.

Native model, code and session routines receive the same already-permitted
business Tool schemas. The agent calls the chosen operation directly with its
structured arguments. No discovery or schema-loading call is needed.

The Higgsfield component joins the website's asynchronous generation jobs inside
that one call, using the original generation receipt and `jobs_wait`. The existing
MCP operation records preserve submission and observation results across recovery;
a lost submission response never authorizes resubmission. Terminal results and
validated image/video attachments return through the existing caller Port. Local
cancellation ends observation without claiming provider cancellation. Failed jobs
are reported, never silently regenerated. MCP transport and standard Tasks remain
provider-agnostic in the MCP component.

The website catalog controls supported models, parameters, input media and result
formats. Reference uploads are separate provider operations; a Berry attachment
does not automatically become a provider upload. A completed result's direct
public media URL can be retained through Web revision 3's `web.download`, then
used with the existing file/media Tools. An unresolved provider job or lost MCP
effect response does not authorize a replacement generation or API-account fallback.
Adding this connection does not replace Video Studio's authored production plan.

Official website-MCP references, inspected 2026-10-10:
[product boundary](https://higgsfield.ai/creator-hub/help-center/integrations/what-is-higgsfield-mcp)
and [agent connection, references and usage](https://higgsfield.ai/creator-hub/help-center/integrations/how-do-i-connect-higgsfield-to-ai-agent).
Website credits have no enforced Berry USD cap in this connection. No real paid
website operation is qualified by the controlled resource-call journey.

The separate 2026-10-10 live CLI-import witness submitted one Seedance 2.5 job
after a 48-credit quote. It retained and decoded the original 1920×1080 MP4
(4.05 seconds), observed a 48-credit balance decrease, and reopened the same
execution and bytes without another submission. The isolated agent's model usage
was USD 0.04984959; website credits are not converted into an invented USD charge.
The media grader passed. The overall report remains inconclusive because the
evidence redactor masked two public OAuth observations. A read-only audit of the
original History independently confirmed one submission, four status reads and
no credential values. Both the original report and supplemental audit are retained
in `artifacts/higgsfield-production-2026-10-10/live-cli-result/`. This does not
qualify a full Video Studio production, account isolation from other provider
clients, artistic quality, or desktop delivery of this revision.

A separate live refresh witness used Berry's ordinary OAuth client and managed
Secrets against the CLI's actual issuer/client. One token POST succeeded and
rotated both tokens while retaining the grant. Only the expiry decision used
controlled time; the renewed absolute expiry used real wall time. No CLI refresh,
generation or workspace change occurred in that witness. Its bounded baseline,
cooldown and sanitized requests are retained in the same directory's
`refresh-live.json`; a real 24-hour wait and unattended long-term reliability
remain separate evidence.

## Developer API: `berry/higgsfield-api@1`

The independent **Higgsfield API** component selects a Secrets reference containing
`KEY_ID:KEY_SECRET`, authorized for `model:<installation>`. It uses the published
`@higgsfield/client` **0.2.6**, npm git head
`e3f274249962417e21f6566d4eecec6d8491d11c`, through `createHiggsfieldClient`.
No module-global credentials, Python sidecar or preview Agent API is used.

Initial finite text-input profiles are Soul 2, Seedance 2.5 and Kling 3.0 Standard.
Their exact endpoint schemas are captured in `models.yaml`; ModelCatalog owns the
admitted model and Tool projections. This first API profile does not implement
uploaded references, Soul-ID training, multi-shot arrays, audio-only generation,
webhooks or explicit provider cancellation. The website MCP tools have their own
schemas and supported operations. Catalog presence is not account availability or
a quality evaluation.

Higgsfield admits its own account credits (`funding: account-quota`). Berry records
that external funding without inventing a USD charge; its local USD threshold does
not cap the developer account. This is not Berry-funded resale. Authenticated
estimates are not invoices or locked quotes, and the status contract provides no
final monetary counter. A Berry-funded supplier/add-on is therefore not published
by this component. Cloud Gateway/Ledger remain the owners of any future Berry offer.

The SDK only submits: `maxRetries: 0`, `withPolling: false`, isolated credentials,
and a 10-second request timeout. It has no public AbortSignal/status/cancel API.
The component joins the submitted SDK promise on close; local cancellation does
not establish upstream cancellation. Bounded authenticated status reads and
unauthenticated output downloads use normal HTTP. SDK submission transport remains
vendor-owned, including its redirect and response buffering behavior; the timeout
is not a separately proven wall-clock cap for every network fault.

Before dispatch, existing scoped State retains canonical body, credential-scoped
identity and a unique idempotency key. Control alone schedules qualified retries.
Acceptance recovery is bounded to the original 15-minute window and exact body;
it cannot mint a replacement key. Accepted jobs are observed through validated
original URLs. Confirmed `failed`, `nsfw`, `canceled` terminate that job, without
resubmission. No automatic remote cancellation or replacement generation follows
from local abort, missing response or download failure. Completed files are retained
in Content (256 MiB per output, at most four outputs), independently of the vendor's
minimum seven-day retention. Reopening a completed result performs no provider IO.

## Evidence and limitations

The shared API documentation index, all its linked shared pages, supplementary
OpenAPI, selected model references, official SDK source/npm artifact and OAuth
metadata were inspected on 2026-10-10. Model reference pages are authoritative for
the selected models; the supplementary OpenAPI contains older examples and is not
used as a full inventory. The alternate device-auth issuer returned 404 for its
OAuth metadata; device flow is not advertised by this implementation.

A real unauthenticated registration probe returned protected-resource metadata
200, Clerk metadata 200 and registration 201 using Berry's existing OAuth client,
PKCE S256, resource audience and loopback callback with connection correlation.
This establishes preparation compatibility only: actual login, token exchange,
refresh and media generation require separate user-account evidence.

Controlled SDK tests use the published library against a local protocol peer and
real persistent State/Content. They cover response loss, restart, original-job
collection, credential change, input mismatch, refusal and terminal failures.
They do not establish real model availability, provider charge/quality, API media
uploads, vendor-side cancellation, hosted/mobile OAuth or production billing.
Current run evidence is retained in
`artifacts/higgsfield-integration-2026-10-10/`.

Sources: [API documentation](https://docs.higgsfield.ai/docs/llms.txt),
[official SDK](https://github.com/higgsfield-ai/higgsfield-js),
[website MCP](https://higgsfield.ai/creator-hub/help-center/integrations/what-is-higgsfield-mcp),
[idempotency](https://docs.higgsfield.ai/docs/concepts/idempotency),
[billing](https://docs.higgsfield.ai/docs/concepts/billing-and-retention).
