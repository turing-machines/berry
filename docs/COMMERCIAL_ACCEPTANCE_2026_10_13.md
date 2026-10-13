# Commercial account acceptance — 2026-10-13

Status: the commercial account cycle is qualified on the deployed release in Stripe sandbox.
Final receipt: `artifacts/commercial-acceptance-2026-10-13/verified.json`.

This qualification covers the shared web application with a hosted machine, and
an actual packaged Windows desktop with a local machine, using public Berry
Cloud, real OpenRouter Grok 4.7 and Stripe sandbox. Provider keys remain in Cloud;
both kinds of machines consume their account's shared allowance.

This is not certification of live payments, Google/Apple approval, human mailbox
placement, capacity, disaster recovery or every provider/add-on. The user's
installed C:\Berry contains concurrent deliveries and was not replaced by this
isolated committed-source candidate. No fleet-wide hosted runtime update is claimed.

## Product corrections

1. Initial account discovery selects exact approved model revisions before
   initializing Home. The machine declaration authorizes initial account model
   operations; existing selections, permissions and preparations prevent automatic
   authority widening. Catalog preferences come from reviewed hosted configuration,
   are validated against supplier identities and are filtered by access/expiry.
   The Cloud image owns its configuration path, independently of an installed
   staging Compose template.
2. A shared client connected before Home exists attaches to the server's existing
   Home when it appears. It sends no input, creates no second conversation and
   preserves selected work/drafts, independent views and machine-generation checks.
3. Restart reconstruction preserves accepted permissions when supplier availability
   changes. Validation distinguishes grants from pinned executable dependencies.
   No Reset, History conversion, binding alias or automatic source update is used.
4. The private relay distinguishes a closed socket from a changed container
   identity. Closing before dispatch returns 503; identity/authority failures
   remain denied. The actual network witness proves zero dispatched mutations.
5. Hosted access renewal coalesces callers and uses its existing 30-second allowance
   with increasing pauses capped at four seconds, instead of stopping after three
   early attempts. Only an explicit 503 for ticket issuance is retried. Genuine
   403, lost replies, one-use login exchanges, payments and inference are not replayed.
6. Short request bursts wait at HostedEdge and HostControlServer before dispatch.
   Existing active limits and heartbeat isolation remain; queue size, two-second
   waiting, cancellation and fresh authority checks are explicit. No command or
   observation is retried. See Cloud `docs/research/2026-10-13-hosted-request-bursts.md`.

The provisional public sandbox catalog is monthly USD: Free (100,000 tokens),
Personal ($19 / 1,000,000), Plus ($49 / 3,000,000), Power ($99 / 10,000,000).
Publication retains immutable revisions, Stripe price bindings and operator
receipts. A future plan selection does not refill the current period. Existing
allowances and the unrelated email add-on remain preserved.

## Final release identity

| Layer | Identity |
| --- | --- |
| Product source | `5975fb44b7c493a471d8f2f66d31ae2ce00d5131` |
| Deployed Cloud source | `c81f0d8cf35476bb63863f3d59539553f67a12c8` |
| Actual Windows package manifest | `1c3221496af5a47ed702c684df053dda09ec9ea7801f8d40f7b534444b6582c1` |
| Parent CI (success) | [38355345082](https://github.com/turing-machines/berry/actions/runs/38355345082) |
| Predecessor Cloud CI/CD (success) | [38355388478](https://github.com/turing-machines/berry-cloud/actions/runs/38355388478) |
| Request-burst CI/CD (success) | [38365391919](https://github.com/turing-machines/berry-cloud/actions/runs/38365391919) |

The final acceptance commit contains only evaluator observations, this report and
the published Cloud gitlink. It does not change packaged or deployed product
inputs; their exact qualified identities remain those recorded above.

The Windows distribution was rebuilt through the guarded `desktop:build -- win32
x64` after the final shared API change. Its eleven relevant packaged runtime
inputs match source byte-for-byte. The final package already passes
`hosted-entry-final-candidate`, exercising independent local/hosted custody,
first-renewal 503 recovery, renewed access and retained machine drafts.

Working edits from other sessions are excluded from commits and retained in main,
including a separate openAgent change in the same API file. The integration receipt
compares the entire peer working delta before and after the source advance.

## Commercial evidence

All evidence is under `artifacts/commercial-acceptance-2026-10-13/`.
Passwords, provider credentials, payment secrets and operator environment copies
are private and excluded from source control.

| Boundary | Evidence | Result and scope |
| --- | --- | --- |
| Fresh public web | `web-12` | Fourteen checks pass on the final deployed release, on one new account without a resumed test: signup, actual email verification, Free funding once, real Grok + exec, usage settlement, actual sandbox Checkout, paid usage, all plan selections, cancel/undo, reload and logout. |
| Actual native desktop through public Cloud | `desktop-12` | Ten checks pass on the final rebuilt package against the final deployed Cloud: no local provider keys; original paid web account; automatic Home; real Tool and settled usage; cancel/undo; same Home/balance after restart; verified re-login; another real Tool in the same original conversation. |
| Account UI and recovery | `account-release-candidate` | 43 checks pass on the final package: immediate shell, account during machine loading, session revocation, network loss/recovery, signup/reset, retained account/session/enrollment/connections across machine Reset, navigation and drafts. Account transport is controlled. |
| Real billing time and failure recovery | `stripe-lifecycle.log` | Actual Stripe sandbox/Test Clock passes renewal, failed renewal without funding, original-invoice recovery/replay with exactly one funding, shared-device allowance, cancellation/undo, closure at paid-period end and refund without Free refill. Supplier transport is controlled. |
| Financial reconciliation | `financial-final-release-summary.json` | All 46 provider operations settle; all 38 financial records captured before the final deployment are unchanged. Unique provider IDs; token charges equal native provider usage; supplier ledger matches exact retained cost observations. Observed aggregate supplier cost $1.213964 across the owned acceptance cohorts. These are provider observations, not an invoice. |

The desktop account is the original paid web account, not a replacement customer
created for native tests. Sandbox subscriptions are left non-renewing with their
funded periods retained. The actual notification uses a provider test recipient
and consumes its original verification token; this does not establish human inbox
placement. Current account reservations, rather than historical reserved amounts
on settled ledger rows, are zero in both final journeys. All eleven task-owned
hosted test machines are stopped through their original accounts, their allocations
are released, and their allowances, data and History are retained. The final web
journey observes two initial account transport 503 responses and recovers without
manual reconnect; no page errors or repeated inference submissions occur.

## Verification

The final client correction passes both typechecks, the 575-file architecture
boundary, six hosted transport checks and nine protocol checks. The earlier Home
correction passes 48 client/history/hosted tests, including four real-machine HTTP
witnesses asserting no POSTs, extra executions or History changes.

The relay correction passes Cloud typecheck and architecture plus 35 relay/edge/
process checks, with one explicit skip, using the runner-owned PostgreSQL fixture.
The integrated runtime correction previously passed 128 selected checks. Final
parent Linux/Windows CI passes, including 2,435 machine tests (thirteen skips).
Final Cloud CI/CD passes all seven jobs: 519 Cloud checks (three skips), 2,435
machine checks (thirteen skips), 43 account-screen checks, image build, actual
gVisor host inspection and staging deployment.

The deployed containers were independently observed at 2026-10-13 08:12:26 UTC:
Cloud digest `sha256:4cd873481fbf66e4e84756d7632b8b9e1241f0cc0ababfa3364cc86b64505aa3`,
shared-web digest `sha256:79f7d1ef0af6eb783aeb89c3a1a0aa1a7b8aef975c995661ff3165a80b3cdd40`.
Deployment preserves thirteen independent services and five protected configuration
fingerprints. Its public browser check passes with no page errors or failed assets.
Provider discovery passes; Google/Apple consent acceptance remains explicitly deferred.

The additional request-burst correction passes Cloud typecheck, architecture and
62 relay/edge/control/worker checks (one explicit skip). Actual queued-message
expiry, cancellation, fresh authority and disconnected relay observations are covered.
A read-only public baseline on the original failed account passes 8 of 16 requests;
eight are explicitly refused with 429. No balance changes or model calls occur.
The identical comparison after rollout passes all 16 requests without retries,
with unchanged allowances and original machine identity. Latency ranges from
1,025 to 1,424 ms (median 1,233 ms). This is one short burst, not a capacity benchmark.

An independent local Cloud main commit introduces provider storage migration 036.
Its exact eight files are preserved in the local merge `00a10fc6`; that unpublished
migration is excluded from this release. Remote Cloud main contains only the
reviewed request-burst correction above its deployed predecessor.

## Preserved original failures

- Earlier public cohorts exposed an empty catalog, missing initial model grants,
  mismatched profile selection and absent deployed default-model configuration.
  Two initial automated Checkout submissions remained unconfirmed; their original
  purchases were continued explicitly. Initial cause was not established.
- Initial native cohorts found Home creation/attachment and restart compatibility
  defects. Other observer failures bound to the host before reopening, posted a
  duplicate refresh during startup (409), or looked for the conversation while
  still on the restored Account tab. Final witnesses observe the original action,
  verify the account, open Home and actually continue real model work.
- `web-7` retained an initial 503/403 connection failure while its machine had
  created Home. Its individual 403 body was not captured, so exact attribution
  remains limited. The independent real-socket witness reproduced the relay's
  incorrect 403 for an unchanged runtime closing before dispatch; its original
  failing check is retained alongside the corrected check.
- Diagnostic `web-8` hit all eight occupied staging slots. `retire-1`, `retire-2`,
  `retire-3`, `retire-4c` and `retire-5` stop only task-owned test machines through
  their accounts, observe allocation release and assert unchanged allowances.
  `retire-6` and `retire-7` subsequently release both diagnostic machines too.
  Data and History remain. An invalid initial retirement declaration and a witness
  expecting 200 for an accepted 202 remain evidence; the accepted stop was observed,
  not replayed. `entry-7` then opens its originally queued machine without model
  work, purchase or manual reconnect; it is diagnostic recovery, not a full cycle.
- Final `web-9` passes signup, verification and settled Free model/Tool work,
  then its original Stripe confirmation has no observed response and collection
  records a TLS reset. This is a failed cohort, not a complete cycle. Independent
  Stripe inspection at 07:12:32 UTC finds the exact original session open/unpaid,
  with no subscription or payment intent. `web-resume-8` explicitly continues
  that account and purchase; no second checkout or repeated Free work is created.
  It again lacks an observed confirmation. `checkout-submit-8` then completes the
  original session after another independent Stripe observation confirms it remains
  open/unpaid without a subscription or payment intent. `web-resume-8b` passes all
  eleven retained-account checks, including real paid work, every plan selection,
  cancel/undo, original Home after reload and logout. The original interruption
  cause is unproven; these are explicit continuations, not uninterrupted passes.
  The maintained payment observer now records actual trusted button events and
  Stripe request/response metadata without query strings, headers or payloads.
  Transient 503 and admission 429 responses in the original startup remain evidence.
- `web-10` exposes a separate observer error before submission: selecting the
  first URL containing `checkout` can bind Stripe Express Checkout instead of the
  visible card form. The witness now waits for the unique visible email field and
  submit button. `payment-frame` proves one trusted click and one confirmation
  against controlled browser frames, with an unrelated Express Checkout frame
  appearing first; no external provider calls occur. This corrects that fixture
  error; it does not establish the cause of earlier unobserved confirmations.
  `web-resume-9` still observes no confirmation or submit-button event. The witness
  now explicitly scrolls the chosen form's button into view before its pre-submit
  capture and single click. `web-resume-9b` records a trusted button click, one
  successful original-session confirmation and all eleven continuation checks.
  `payment-frame-final` and the final evaluator typecheck pass. No product code
  changed for these observer repairs; the deployed/built identities above remain exact.
- `web-11` exposes a product failure: background reads saturate account/host
  connection admission and the original first message receives 429. Delivery
  remains unconfirmed; the witness never repeats inference. This motivated the
  request-burst correction and the retained-account before/after read comparison.
- Earlier CI failures include stale Tool/output fixtures, native reconstruction
  defects, a Windows worker deadline and missing private ACP inputs. Local direct
  edge tests were correctly refused without runner-owned PostgreSQL. One selected
  client command named a nonexistent extra file; only its six reported hosted
  checks ran, and the intended existing protocol file was then tested separately.
- Superseded own runs were explicitly cancelled and retained. Scheduled follower
  38352055576 refused to downgrade the then-explicit 215cafac pin to older qualified
  8a06d977 and did not mutate staging. No peer CI run was cancelled.

A local Usage estimator can retain unknown remote cost; commercial accounting is
independently verified in Cloud. Original failed/continued cohorts are never
relabelled as uninterrupted passes. Scoped acceptance is not a blanket claim that
every platform feature, production payment or installed user artifact was tested.
