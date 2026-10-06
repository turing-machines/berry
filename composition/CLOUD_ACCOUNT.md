# Berry Account

Open **Settings → Account** in the shared RN/Expo application. Sign-in,
registration, verification resend, profile editing, allowances, plans and add-ons
are built-in screens. No Cloud component installation or browser sign-in handoff
is required. The default account service is the isolated staging origin,
`https://billing.stage.strawberry.ai`.

`composition/cloud-account.ts` owns the machine's account connection and its
`account` HTTP channel. `clients/app/src/components/cloud-account.tsx` is the
shared screen; platform payment modules contain only payment presentation.
Desktop runs the local machine; web and mobile builds use the same account
screen on their connected machine. Independent web/mobile login before connecting
to a machine is not delivered by this transport. Local operation with other
providers remains available without a Berry account.

## Custody and recovery

Account → Email observes reserved mailbox names and independent machine Read/Send
permissions through the public Cloud codec. Existing State retains one exact
pending mutation before dispatch; Secrets retains session custody. Refresh reads
only, Resume repeats the original identity and revision, and Dismiss cannot undo
a remote effect. Conflicting server observations preserve local edits for review.
Reserved addresses explicitly report that delivery is not connected. See
[Mail](../docs/MAIL.md) and [the acceptance record](../docs/MAIL_UI_RESEARCH_2026_10_06.md).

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
retains its intent and clears access only after remote revocation is confirmed.
Removing local custody alone cannot establish remote logout.

One previously selected account installation migrates through ComponentManager
without copying credentials or changing its State namespace, origin, connection,
enrollment or accepted model identity. Its former selection is removed only after
the account opens. Multiple saved connections require explicit migration selection;
no account is guessed and all original records remain retained. A disabled saved
selection is not automatically enabled by migration.

Cloud owns the catalog, commercial grants, provider keys and billing. Plans and
add-ons are data. Checkout IDs are retained before dispatch; uncertain responses
resume the original purchase. Opening a payment or receiving its completion callback
does not grant quota: only reconciled funding can do that. Payment observations
poll at five-second intervals for at most twelve attempts per unchanged state.

The desktop/web payment adapter presents an isolated Stripe document, passing
only the current payment's client secret. No account bearer or machine bridge is
available to Stripe scripts. Purchases require the server's publishable-key
configuration; native storefront purchases are disabled until their distribution
contract is implemented. Plan access and allowance display remain shared.

## Models and shared funding

Sign-in refreshes available models. **Refresh available models** requests another observation. Cloud publishes only configured
profiles eligible under the account's current service grants. This observation
reserves nothing. Select **Apply Cloud models** to reopen the machine with changed model availability; normal
opening uses the saved catalog without a network discovery request. The existing
machine permission ceiling still controls which models a bundle may select.

The account connection implements `ModelProvider` and supplies `adapters/models/cloud.ts` generation resources
through the ordinary model catalog. Profiles are finite text request/reply, with
explicitly advertised client function tools and local final-output validation.
They do not advertise streaming, media, classification or vendor reasoning controls.
Requests are limited to 128 messages, 32 tools and 24 KiB of complete input.
Preparation keeps the full request; overflow refuses before dispatch rather than
silently truncating context. Model prices are unknown in the machine catalog:
flat plan allowances are not invented per-token retail rates.

Machine History retains exact prepared input and Control's globally scoped call
ID. That ID deterministically names one Cloud operation. `periodId: "current"`
asks Ledger to select a compatible funded period once under its account lock;
renewal cannot move an accepted operation to another period. The same Cloud
Ledger and supplier exposure reservation serve local and hosted enrollments.
The current supplier profile conservatively reserves its verified full context
ceiling plus the requested output bound. Practical tighter bounds remain a gate.

Submission sends one POST. Lost acknowledgement allows only reads of that
operation. Recovery after process loss uses the original input and GET only;
missing, partial, unavailable or malformed output leaves the call unresolved.
A complete supplier error records its evidence without automatic regeneration.
Complete responses retain ordered original supplier observations and the billing
receipt independently from the finite model continuation. Only complete validated
proposals reach the ordinary machine Tool admission checks.

Account/origin/enrollment/profile determine the resource identity. Current key
rotation preserves it; every outbound request rechecks common Secrets custody.
Disconnect, pending rotation or missing access cannot use a previously cached key.
The bounded State catalog keeps up to 512 exact historical profiles, with at most
256 currently advertised. Growth beyond that bound refuses the update. Removed
profiles cannot be selected for new preparation but preserve their original
read-only recovery binding; they are never replaced with a newer model.
This preserves the model call's recovery interface, not the availability of every
bundle that depended on that model. Existing installation rebinding can still
refuse an unavailable execution dependency; a newer profile cannot replace an
accepted bundle's original dependency. The process-loss witness below uses a
host Step and the real model binding, not a packaged assistant journey.

## Evidence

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
