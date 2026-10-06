# Berry Cloud connection

Install **Berry Cloud** through Settings → Components, apply changes, then open
**Berry Cloud** under Tools. Choose a writable store and select **Sign in or
create account**, followed by **Open browser to sign in**. The browser must run
on the same computer as the desktop's local backend. The current default origin
is the isolated staging service, `https://billing.stage.strawberry.ai`.

The package is optional (`berry/cloud@1`), contributes discovered text model
resources, and does not provision a hosted machine. An existing machine gets no new package
merely because a distribution advertises it. A second connection needs its own
component ID and configured secret reference. Account affinity and the original
origin remain fixed for each connection; install a separate connection to select
another account or origin.

## Custody and recovery

Component-scoped State retains stable directory/enrollment IDs, the account
subject and the account ID. The common Secrets owner stores one encrypted
credential value containing the native human session, machine credential, exact
pending issue/rotation proposal and disconnect intent. The component never stores
bearers in configuration, History, renderer responses or browser preferences.
Common Secrets selects storage; Berry Vault keeps its existing OS protection.

The account component uses the public `@berry/cloud-client` package's finite PKCE
loopback owner and gateway transport with scoped operation receipts and bounded
read-only response recovery. The desktop bridge accepts an exact account URL from a trusted local
machine view; it has no account HTTP proxy or credential API. Cancellation closes
the listener. Closing or removing the component releases its local resources and
preserves saved State and custody; it does not claim remote revocation.

Before issuing or replacing a key, the component saves the exact key, expiry and
expected Cloud revision. **Resume connection** reuses that proposal after a lost
acknowledgement or reopen. A stale or revoked credential grant refuses dispatch.
The current seven-day machine credential is renewable through **Renew machine
access** while the human session remains valid. Expired human authorization needs
fresh browser consent. No timer extends it silently.

**Disconnect account** saves its intent before remote logout. Local session and
key material are cleared only after the server confirms logout or rejects the
session as unauthorized. A failed acknowledgement remains resumable. Deleting a
local secret cannot prove remote logout; the view states that remote sessions
may remain. Reauthorization retains the same enrollment identity and replaces its
credential. It does not create an extra hosted machine or another allowance.

Account balances are server observations with a verification timestamp. There
is no background Cloud polling. The local view stream reads custody only; explicit
refresh or connection operations contact Cloud.

## Models and shared funding

After signing in, select **Refresh Cloud models**. Cloud publishes only configured
profiles eligible under the account's current service grants. This observation
reserves nothing. Reopen the machine to apply changed model availability; normal
opening uses the saved catalog without a network discovery request. The existing
machine permission ceiling still controls which models a bundle may select.

The component implements `ModelProvider` and supplies `CloudGeneration` resources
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

The design follows the Cloud repository's
[desktop custody research](../../cloud/docs/research/2026-10-05-desktop-custody-and-connection.md).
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
[research](../../cloud/docs/research/2026-10-05-model-discovery-and-machine-binding.md)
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
