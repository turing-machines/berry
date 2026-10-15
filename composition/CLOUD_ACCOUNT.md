# Berry Account

The shared RN/Expo client requires a verified Berry Account session before it
loads the machine workspace. Signed-out clients show only the strawberry sign-in
screen. Once signed in, open the round **Account menu** at the end of the taskbar,
then **Manage account**. **Settings → Account** opens that same destination. Sign-in,
registration, verification resend, profile editing, allowances, plans and add-ons
are built-in screens. No Cloud component installation or browser sign-in handoff
is required. The default account service is the isolated staging origin,
`https://billing.stage.strawberry.ai`.

The top-right gear opens **Developer settings** on the sign-in screen and account
page, including web and mobile. **Cloud server** lives inside that secondary
screen; no server label or selector appears in the ordinary sign-in form. The machine
offers Berry Cloud, Dev Cloud (`http://127.0.0.1:8788`) and a custom HTTPS origin.
HTTP is accepted only on IPv4 loopback; that address denotes the machine host.
The local development service is documented in `cloud/docs/DEVELOPMENT.md`.
Choosing a preset does not start a server or create an account there.

Sign out before changing servers. A confirmed selection atomically retains the
previous connection configuration and selects the next one in existing State.
The previous account then denies access and outbound requests until the ordinary
machine reopen applies the selection. Desktop provides **Save and reconnect**;
clients without local host control report the saved choice and require reopening
the connected machine on its host. A lost reopen response leaves an explicit retry.
The desktop host validates its issued local connection even before sign-in; it
does not require the client to read protected machine contents to reopen.

Each origin has its own State namespace and Secrets reference. Returning to a
server restores its exact enrollment, subject, model catalog and pending purchase
or mailbox evidence, with a fresh verified sign-in. The original migrated/default
connection keeps its namespace, secret name and model identities. State CAS
refuses a stale choice. No credentials are forwarded to a new server, no model
binding is rebound, and machine History, Home, installations and drafts remain.
The selection itself sends no request to the target service. An unavailable
server is reported by ordinary sign-in/recovery; it is not an automatic fallback.
See the [selection research](../docs/CLIENT_UX_ARCHITECTURE.md#cloud-server-selection-research-and-design-before-implementation).

`composition/cloud-account.ts` owns the machine's account connection and its
`account` HTTP channel. `clients/app/src/components/cloud-account.tsx` is the
shared screen; platform payment modules contain only payment presentation.
Desktop runs the local machine. Browser entry observes its own HttpOnly Cloud
session and then connects to the account destination through the existing hosted
edge. Native mobile custody remains a separate transport gate. See
[Clients](../docs/CLIENTS.md#browser-account-entry-2026-10-09). The machine runtime and already
admitted background operations remain independent of client login; signing out
does not erase or stop them. The client entry requirement supersedes the earlier
optional-account UI policy.

The entry screen reuses the legacy strawberry artwork and headline. Email expands
to sign-in, registration, verification resend and reset-request steps. The existing
service routes complete email verification and password reset; the user returns
to the shared screen to sign in. Google and Apple controls are visibly unavailable
until provider configuration and the corresponding platform return transport are
implemented and verified. They do not start a placeholder authorization flow.

The application root observes the account channel once for the entry gate, avatar
and account page. Conversation is constructed only after authorization; signed-out
boot does not request machine contents. Main and independent windows share this
rule. Explicit destinations remain pending behind it. Normal sign-in opens Home;
logout unmounts the workspace and its observations, including embedded views.
History, saved drafts, installations and presentation preferences remain intact.
Presentation state holds form input only; no renderer session store is introduced.
The channel reports transient `feedback` separately from its connection `phase`,
so an accepted signup can advance to email instructions and a refused request
remains actionable. A fresh account retains its observed signed-out phase while
authentication is pending. Profile details and commercial observations remain
authoritative server projections; technical connection controls are disclosed on
request. See the [account UX research](../docs/ACCOUNT_UX_RESEARCH_2026_10_06.md).

## Custody and recovery

### Hosted affinity

The same account owner accepts the optional public `berry-hosted-account-v1`
projection from `composition/serve.ts`. The host supplies only origin, account ID
and Cloud directory machine ID through a read-only file named by
`BERRY_HOSTED_ACCOUNT`; no credential belongs in that file or environment value.
The published decoder lives in `@berry/cloud-client/machines`.

Initial hosted model discovery reopens the unstarted machine once the models
Cloud opens are saved; its components then reach the Assistant's authored model
connections through the account. Offers for models no component describes
neither block that opening nor acquire permissions. Existing executions keep
their preparations; this initial opening never upgrades accepted work. The
published finite profile advertises its supported output ceiling and optional
reasoning choices, independently of the model's default response size. Both
shipped agents must prepare against those capabilities in the hosted process
test.

Request routing is part of the application contract: the Cloud edge and host
relay carry execution history, instance settings, bundle inspection, messages and
bounded file transfers. Their release must be followed by authenticated public
onboarding and actual agent opening; a signed-out web smoke check is insufficient.
Model discovery and preparation do not prove financial admission or a provider
response. Those require their own bounded live check and original usage evidence.

Initialization atomically retains the projection and normal account configuration
in State. It refuses adoption of an already configured account. Reopening with
a missing or changed projection refuses account access; hosted Developer settings
cannot select a different Cloud origin. Internal machine/generation identity is
independent of the retained Cloud directory ID. Reset selects the original account
records through the existing owner and preserves this distinction.

A projection grants no human session or model access. Hosted sign-in first checks
the verified session's existing account before retaining its subject or credential.
It then observes the exact owned hosted directory record and uses ordinary
Secrets custody and session-bound enrollment. It never registers a local machine.
Both kinds recover the exact enrollment with `GET /api/enrollments/<id>`;
inventory size cannot change the identity or select a different key. Failed or
unknown issuance retains the original proposal for explicit Resume.

The account channel exposes its nonsecret `hosted` projection for initial host
readiness. That observation is not sign-in and does not authorize a renderer.
The [Cloud research and acceptance record](../cloud/docs/research/2026-10-07-hosted-account-affinity.md)
distinguishes this mechanism from authenticated hosted egress, session transfer
and shared-client hosted opening, which retain their own acceptance gates.
The subsequent [account egress witness](../cloud/docs/research/2026-10-07-hosted-account-egress.md)
passed ordinary sign-in and Vault custody in two real gVisor machines, exact
enrollment recovery and logout revocation. Its CA, Vault-only assembly, initial
placement and supplier are controlled; shared-client opening is still separate.

### Reset and custody retention

A machine reset is not account logout, account deletion or device removal. The
desktop reset retains the selected Cloud origin, saved per-origin connections,
account/subject affinity, original enrollment and exact credential references.
Other machines and account-owned data are unaffected. Fresh session validation
still applies after reopening; reset does not extend or revive an expired session.

`retainCloudAccount` selects the account owner's existing State records;
`retainMachineSetup` adds configured components, permissions and Secrets metadata. After
the desktop has closed its owners, Reset holds History's exclusive lock, writes
that finite selection and its content closure into the existing durable reset
intent, erases machine execution/workspace data, and restores it through ordinary
State commits before boot. The intent is removed only after restoration. Recovery
after erasure or a partially acknowledged restoration uses the same selection;
it never recaptures empty defaults or overwrites a changed record. Initial History
anchors remain empty and machine/generation identities retain their existing rules.
No token or password enters the intent, State or History. Original encrypted
custody remains outside the erased workspace. Berry Vault selections, including
non-default installation IDs and aliases, are retained with their references.
A different store implementation needs an explicit retention contract; reset
refuses before erasure rather than substituting custody or losing its access.
Confirmed account migration markers are retired during retention; unfinished
migration refuses reset. Logout and choosing another Cloud remain explicit actions.

Controlled reset tests cover interrupted restoration, affinity, unavailable custody
and erasure of unrelated data. The `cloud-account` Windows journey additionally
checks that a signed-in reset keeps Home ready and connections available without
ambient credentials, and preserves the session, account and enrollment without
signup, login, logout or key rotation, and leaves another machine's record intact.
These checks do not certify arbitrary third-party secret stores or native mobile
runtime behavior.

Account → Email observes reserved mailbox names and explicit Read/Send access for
each account machine. This is separate from the sign-in contact. Primary-address
changes retain aliases; permission changes do not grant agents machine Tools.
The channel uses the published Cloud metadata codec and existing State for one
pending mail proposal. Refresh reads; Resume repeats the exact saved identity and
revision; Dismiss clears only that local proposal. The shared screen preserves
drafts after errors and refuses to overwrite changes observed from another machine.
Transport availability comes from the selected Cloud service's observation. The
public staging service and designated local dev service now have real account
mail transport; local dev authentication notifications still use their separate
test sink. [Mail](../docs/MAIL.md) owns this boundary
and [UI research](../docs/MAIL_UI_RESEARCH_2026_10_06.md) records the design evidence.

Mail UI acceptance (2026-10-06): the isolated packaged Account → Email and
client-navigation journeys passed on artifact
`87dac86f1eb88bd275ebd8989acd6c99cc843e016684030cf6c909b8b81eac74`, then that exact
artifact was delivered differentially to `C:\Berry`. The UI research retains
failed attempts, draft/accessibility corrections, check limitations and delivery
evidence. This client delivery does not deploy the Cloud mailbox API, migrate a
legacy receiving namespace or enable message transport.

Machine State retains connection affinity, directory/enrollment IDs, the subject,
exact model profiles and pending purchase intent. The existing Secrets owner
retains the signed human session, enrollment credential, exact pending key
proposal and disconnect intent. Credentials never enter History, configuration
or account view responses. Passwords are submitted once and are not persisted.
Better Auth owns authentication and requires the canonical account Origin;
the host consumes its signed `set-auth-token` header, never the unsigned body token.

Sign-in retains session custody before account/local enrollment. It does not
allocate hosted compute or storage. Key rotation retains its exact proposal before
dispatch. **Resume account connection** recovers that proposal. **Sign out**
retains its intent and immediately withdraws client access, before remote logout.
Credential clearing waits until remote revocation is confirmed.
Removing local custody alone cannot establish remote logout.

Machine credential refusal is separate from human-session expiry. The account
owner tags requests by the credential actually used: a 401 for the machine key
retains verified client access and presents machine reconnection; a 401 for the
human session closes access. Restart/Reset refresh cannot turn an expired or
refused machine credential into a sign-in requirement. Reconnection retains the
original enrollment and proposal; it never dispatches inference.


The account owner projects `access.until` from the original verified human
session, its current custody revision and the actual Better Auth expiration.
This in-memory observation lasts at most sixty seconds and refreshes fifteen
seconds before its deadline while observed. Concurrent readers share the same
check; failed observations retry no more frequently than ten seconds. Restart
never trusts an old observation. The `session` action revalidates on client resume.
A client also enforces the deadline locally if transport stops delivering updates.
Known expiration, revoked custody, missing credentials and disconnect intent deny
access. A transport failure during early renewal retains only the remaining
original lease; it cannot extend that deadline. An interrupted client observation
uses the same bounded lease only for its original API owner. Account details and
avatar identity do not equate connection phase with authentication. Read-only
session recovery retries automatically and then reloads account details; it never
replays enrollment, rotation, purchases or other uncertain mutations. Without a
current verified lease the workspace stays hidden with retry, including after
restart. Settings is never a sign-in bypass. No second session store is introduced.

This is the shared product client's entry contract. The existing machine HTTP
bearer remains a separate administrative capability used by CLI and host
integrations; an account projection is not a replacement API credential. The
machine API still validates that bearer for every request. Possession of it, or
local OS access to the profile, is not restricted by hiding a renderer. A future
per-person remote machine service needs its own transport admission contract.

One previously selected account installation migrates through ComponentManager
without copying credentials or changing its State namespace, origin, connection,
enrollment or accepted model identity. Its former selection is removed only after
the account opens. Multiple saved connections require explicit migration selection;
no account is guessed and all original records remain retained. A disabled saved
selection is not automatically enabled by migration.

Cloud owns the catalog, commercial grants, provider keys and billing. Plans and
add-ons are data. Checkout IDs are retained before dispatch; uncertain responses
resume the original purchase. Opening a payment or receiving its completion callback
does not grant credits: only reconciled funding can do that. Payment observations
poll at five-second intervals for at most twelve attempts per unchanged state.

Subscription changes use that same account channel. The shared application sends
`subscription` with an original `id`, `subscriptionId`, observed `expected`
fingerprint, and `change` (`plan`, `cancel`, or `keep`); plan selection also names
its offered `priceId`. The machine retains that exact proposal in account-scoped
State before dispatch. Browser custody retains it under the selected Cloud and
account. A lost response exposes Resume; reconstruction never creates a new
identity. A definitive conflict clears the local proposal so the user can refresh
the original subscription. Cloud owns acceptance, bounded reconciliation and
durable uncertainty, not the renderer or machine.

The common account screen shows the current allowance and next selected plan,
with an explicit confirmation dialog for changes and cancellation. Refresh
billing schedules the existing Cloud readers; it never submits payment. Secure
card and invoice management opens a restricted Stripe portal through a second
user gesture after the short-lived link is received. The plan-switch and funded
period laws belong to the [Cloud subscription contract](../cloud/docs/STRIPE.md)
and its [research and acceptance record](../cloud/docs/research/2026-10-10-subscription-lifecycle.md).

Local subscription qualification, 2026-10-11: the complete sandbox management
journey passed using the renderer extracted from the actual Windows package,
including plan changes, cancellation, reload, undo and repeated sign-in. Product
source `0030c794b9a0e6d1355d600b28c9c66c81c928b3` built artifact
`43a3f2b500f85824623f6b8bc525934e8bc9cba4defbfb13636c0574b6050751`.
That package also passed its native account journey in an independent profile
while the user's existing Berry continued running unchanged. Installation was
explicitly deferred; later source commits are not certified by this artifact.
The linked Cloud record retains exact trials, controlled-fixture boundaries and
original failures. The
earlier thermally cancelled full root suite remains unqualified.

The desktop/web payment adapter presents an isolated Stripe document, passing
only the current payment's client secret. No account bearer or machine bridge is
available to Stripe scripts. Purchases require the server's publishable-key
configuration; native storefront purchases are disabled until their distribution
contract is implemented. Plan access and allowance display remain shared.

## Models and shared funding

One subscription pays for every model Cloud opens, in credits (retail nano-USD;
one displayed credit is one US cent). The account owns discovery and custody;
model components own descriptions and protocols. The account does not supply
model connections of its own.

Sign-in, **Refresh account** and **Refresh available models** save Cloud's
current discovery in account State; discovery reserves and grants nothing. A
machine with no saved discovery, or one saved under a retired Cloud contract,
discovers once after its session is verified; otherwise opening uses the saved
observation without network IO. A changed set applies when the machine reopens:
an idle host reopens by itself, and the account view offers **Reopen with
current Cloud models** while work is in progress. Failed discovery is reported
in the model status and leaves account access unchanged.

`ComponentHost.accountModels()` hands each model component the saved, unexpired
profiles for that opening, a Gateway client bound to account custody, each
profile's route identity (origin, connection, enrollment, account, profile) and
Live access. A component that holds no key of its own describes each model
Cloud opens under its existing connection, such as `openrouter-grok-4.7` or
`gemini-live-conversation`: Cloud's bounds apply, `funding` is `account-quota`
and no local tariff is recorded. A profile matches a component model by
supplier model id and operation; two offers for one model route nothing.
OpenRouter carries Chat, classification and media; Gemini Live carries its
qualified conversation profile. An installation with its own selected key uses
it for every model; a missing or failing selected key never falls back to
Cloud. Authored roles and agent permissions therefore name the same
connections on both routes, and the machine permission ceiling is unchanged.

Cloud Chat uses the connection's dialect for tool schemas and text decoding,
exactly as on the user's own key. Requests carry text and immutable inline
images within 512 messages and 768 KiB; tool results reach the model as text,
with omitted media noted. Routing, plugins and stream options are Cloud
supplier policy. Overflow refuses before dispatch rather than truncating.

Machine History retains exact prepared input and Control's globally scoped call
ID. That ID deterministically names one Cloud operation. `periodId: "current"`
asks Ledger to select the active plan period once under its account lock;
renewal cannot move an accepted operation to another period. The same Cloud
Ledger serves local and hosted enrollments.

Submission sends one POST. Lost acknowledgement allows only reads of that
operation. Recovery after process loss uses the original input and GET only;
missing, partial, unavailable or malformed output leaves the call unresolved.
A complete supplier error records its evidence without automatic regeneration.
Complete responses retain ordered original supplier observations and the credit
receipt independently from the finite model continuation. Only complete validated
proposals reach the ordinary machine Tool admission checks.

The route identity survives key rotation; every outbound request rechecks common
Secrets custody. Disconnect, pending rotation or missing access cannot use a
previously cached key. A connection has one description per opening: when Cloud
changes or withdraws a profile, calls prepared under the earlier revision keep
their retained evidence but are not recovered through the new revision.

## Evidence

Account UX verification, 2026-10-06: both TypeScript projects, 69 affected parent
tests and Cloud's 174-test check passed. Packaged Windows account version 3 passed
its complete email UI sequence against a controlled HTTP peer, including
uncertain logout, reset/old-password refusal and account/enrollment continuity
across reopening. The independent navigation scenario passed retained Home,
drafts, notifications and all four taskbar positions. Android/iOS exports passed;
physical mobile authentication and provider OAuth remain unverified.

The full Windows artifact
`1c17690ea0ae6da2e2c6d70edf033f390be651b9a766b6bf543817e0c89e964c`
was delivered to `C:\Berry` with five changed files and unchanged machine,
generation, Home, installation selections and original instance outcomes.
The root common check remains blocked by the unrelated Terminal Bench dependency
violation. Exact evidence, failed attempts and delivery receipts are recorded in
[Client UX architecture](../docs/CLIENT_UX_ARCHITECTURE.md#22-account-identity-and-email-entry-2026-10-06).
Controlled email-link completion is not delivery to a person's inbox.

### Earlier universal-account implementation evidence

The [universal account research](../cloud/docs/research/2026-10-06-universal-account.md)
owns the current platform decision and primary-source review. Controlled tests
now submit shared native forms over the real machine HTTP channel, check signed
session custody, preserve model bindings through installation migration and
refuse automatic activation of a disabled selection. Purchase recovery keeps its
original ID and terms after a lost acknowledgement. Existing model recovery
witnesses retain their original dispatch and GET-only recovery boundaries.

The Windows account scenario now opens the built-in Settings tab, exercises a
local form refusal and verifies account identity across reopening. It neither
installs an account component nor starts a browser sign-in flow. Cloud separately
checks its actual signed Better Auth session contract and renders a real sandbox
Stripe card field inside the isolated payment shell. Rendering is not a completed
embedded card payment or a 3DS acceptance witness. Android and iOS exports prove
shared-source bundling, not native device or storefront acceptance.

Verified delivery, 2026-10-06: Cloud passed 174 tests; the final focused parent
run passed 76 tests in the working checkout and 74 in the prepared commit snapshot
(which excludes unrelated in-progress tests). Both TypeScript projects and the
359-file architecture check passed in that snapshot. The working tree still has
an unrelated Terminal Bench dependency violation; no green full-check claim is
made for those changes.

The final Windows witness passed at `/tmp/berry-eval-Bjc9jI/trials/001`, source
`75949615ca1aa4ed9ec6ee9e83c1c584c6c297bf7609c217d2398b3424565d98`, desktop
`0ed4c5134fcd1f24fb5515ba1ff52bacf7649056b64881607ca11b1dcdce1f75`.
Android and iOS exports are retained in `/tmp/berry-account-native-final`.
The verified desktop was delivered differentially to `C:\Berry`: 17 changed
files and three retired files, with changed bytes verified. Read-only delivery
observations retained machine/generation, Home, both instances and installation
selections; the built-in `account` channel is available. History advanced from
9182 to 9186 during normal opening. Delivery receipts are
`/tmp/berry-account-delivery-before.json`, `/tmp/berry-account-delivery.json` and
`/tmp/berry-account-delivery-after.json`. The destination was not used as a test
fixture; no login, purchase or model call was exercised there.

## Retained earlier evidence

The following records describe the implementation at their stated dates. They
do not describe the current account entry point or certify the current artifact.

The design follows the Cloud repository's
[desktop custody research](../cloud/docs/research/2026-10-05-desktop-custody-and-connection.md).
`tests/cloud-account.test.ts` exercises the real public Node client, encrypted
Vault custody, actual loopback callbacks and a controlled Cloud HTTP fixture.
It covers lost issue/rotation acknowledgements across reopen, exact replay,
logout uncertainty, expired sessions, account/origin refusal, revoked custody,
failed proposal writes and credential absence from public observations/History.
`tests/secrets-architecture.test.ts` covers the common managed capability and CAS.

`evals/scenarios/cloud-account.ts` is a separate packaged Windows witness. It
installs the optional package, checks the account view, observes the native browser
IPC with OS browser launch intercepted, cancels sign-in and reopens the same
isolated profile. It makes no live account or provider request. The existing
Cloud native-authorization witness proves the real browser/server PKCE boundary;
neither witness alone proves completed login through the packaged product.

The desktop build contains only the public Cloud client, pinned by the submodule
revision. Evaluation snapshots capture its bytes and replace the mutable workspace
package link; changing a working copy cannot hot-apply code to an existing trial.

Verified on 2026-10-05: the common `npm run check` passed 1,272 tests with five
skips. After the packaged host exposed a channel-name refusal, the corrected
host admission and local IPC ownership passed 17 focused Cloud/desktop tests;
TypeScript and architecture checks passed again. The final isolated Windows
trial `/tmp/berry-eval-Kz4wsu/trials/001` passed with no evidence gaps, including
visible cancellation and reopening. Its desktop manifest identity is
`a1c6807189a61a05f1e31013610c7107bad13d66a50a9c81557d3cc5bbc191d0`;
its scenario source identity is
`f85de656c6a6633fcc17be90e902b4ead763a0dd2defee4b3410610af5f33069`.
The earlier failed host admission and redacted-evidence attempt remain retained
at `/tmp/berry-eval-XVWHjA` and `/tmp/berry-eval-O5QeDZ` respectively. This build
was not deployed over the user's running application.

Gateway transport update on 2026-10-05: evaluation snapshots now capture the
public gateway entry and shared operation codec as well as native authorization.
The updated immutable-package witness, account component and evaluation harness
passed 48 focused tests; root TypeScript and the 354-file architecture check also
passed. This does not add a model binding or replace the earlier desktop product
acceptance with a new Windows build.

Model binding update on 2026-10-05: the discovery and binding
[research](../cloud/docs/research/2026-10-05-model-discovery-and-machine-binding.md)
is implemented. Root/client TypeScript and the 355-file architecture check pass.
The full sequential test run passes 1,281 tests with five skips. New controlled
witnesses cover explicit catalog refresh, account scope, immutable profiles,
custody rotation, removal, input/output validation and refusal of partial Tool
proposals. `tests/cloud-generation-recovery.test.ts` kills a real machine process
after HTTP submission, reopens its retained History and recovers through GET only.
It also verifies missing output and replacement-account refusal. Cloud separately
verifies the actual PostgreSQL/gateway contract; the parent witness uses a
controlled HTTP Cloud boundary. Neither calls a paid supplier.

Validation retained the failed attempts: two repeated parallel runs had process
failures in existing connection/server/evaluation tests, including one reported
Node SIGSEGV before a server listened. All 93 targeted tests passed separately,
then the complete suite passed with `--test-concurrency=1`. This does not diagnose
or claim to fix the host/runtime crash. The earlier full parallel run passed
1,280 tests before the final HTTP-diagnostic test was added.

These changes have no new packaged Windows acceptance or public deployment.
Live packaged sign-in/consumption, practical quota bounds, production catalog
and supplier-region acceptance, content retention and hosted execution remain
separate commercial gates. The staging account catalog currently grants no
provider service; refreshing it is not proof that a paid model is available.

Main integration on 2026-10-06 preserves the current Home/taskbar shell and local
capability/device work. All 115 focused account, model, custody, desktop-contract,
manifest, update and evaluation tests pass in the main checkout. The prepared
commit snapshot passes both TypeScript projects and the 357-file architecture
check. The working checkout's architecture check separately reports an existing
Terminal Bench boundary violation; that unrelated change was retained. No new
Windows artifact was built or delivered during this integration.

Transport continuity verification, 2026-10-07: the isolated Windows
`cloud-account` version 8 journey passed all 38 checks on artifact
`945687086a2db3ba617b197ca0aea86b13060102d1076f1a7dfb4bb77bfb4498`.
Trial `ba531534-33db-4832-b03a-87e436b813bb` includes short Cloud loss,
automatic session recovery, renderer-network loss and unchanged authentication
mutation counters, alongside logout, revocation, restart and reset retention.
Read-only delivery observation changed the existing account projection from
`unavailable` with valid access to `connected`, preserving both conversations,
Home, History revision, generation, selections, permissions and secret metadata.
The [implementation record](../docs/AGENT_HEADER_RESEARCH_2026_10_07.md#implementation-and-delivery-evidence)
retains failed predecessors, source/artifact identities and verification limits.

## Account machine management

The built-in account owner projects the optional hosting profile, one keyset
inventory page and one selected hosted status through the existing `account`
channel. The shared RN/Expo Machines section can request explicit creation and
revision-bound start/stop. Plans govern shared tokens; Free supports local and
hosted machines, with physical capacity admitted by Cloud independently.

`hosting-request` retains the exact account, request ID and original create or
desired-state proposal in existing State before HTTP. An unknown response or
invalid returned ownership keeps that proposal. Resume uses the original ID and
revision after reconstruction. A known first refusal may clear it; an uncertain
resumed proposal is kept until resolved or explicitly forgotten. Forgetting does
not cancel remote effects. No human session or enrollment credential enters State or the renderer, and this
management surface does not enroll another local machine, issue model grants,
change the configured startup agent or move History.

The public `@berry/cloud-client/machines` codec bounds pages, checks ordering,
account/record identity, resource sizes and status fields, and omits any physical
locator. Desired state and recorded process phase are distinct. The optional
server profile controls whether new creation is available; its absence leaves
inspection and lifecycle management available. Hosted affinity and ordinary
sign-in through Secrets now have separate isolated acceptance above. The
[hosted opening follow-up](../cloud/docs/research/2026-10-07-hosted-client-opening.md)
connects the shared client's existing Api and Client to the exact mounted
transport. `machine-access` is a private action response containing only bounded
transport access. It rechecks the original custody revision before publication;
a hosted owner can issue access only to its own projected directory ID. It does
not mutate identity, install capabilities, start compute or grant model access.

The first sign-in on a hosted machine uses the existing built-in form and creates
its own session in Secrets. Before displaying the workspace, the client replaces
the source device's opening ticket with one issued from that independent session.
AuthorizedWorkspace renews it before expiry without replacing Client or its
conversation, and saves it through the existing platform connection owner. Api
refuses new IO after the original wall-clock or monotonic deadline; renewal never
replays a business command. Failure closes the workspace with explicit recovery.
Expired saved access and a browser suspended beyond its deadline require opening
again from a live account. Closing a view does not sign out or stop the machine.

There is no automatic session handoff or new refresh-token store. Never copy a
full session into another machine, use the local registration default or infer
a key by name. The gateway needs the explicit `session-v2` profile for the exact
access-issuance POST. Public hosted deployment, the production machine assembly,
reset qualification in that deployed profile and native mobile acceptance remain
separate gates; the linked record distinguishes checks and packaged evidence.

The 2026-10-07 customer-control slice passed both TypeScript projects and the
three new controlled account tests for lost acknowledgement, reconstructed-owner
resume, stale revision, foreign response and scoped forgetting. Cloud passed 322
tests and an isolated two-machine remote lifecycle witness with actual Free
account creation. The [Cloud execution record](../cloud/docs/research/2026-10-07-customer-hosted-machines.md#executed-acceptance)
retains the full parent run's qualification failures, successful 104-test affected
recheck and remaining limits. No packaged Windows UI acceptance or user-machine
delivery is claimed for these controls.
