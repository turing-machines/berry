# Staging TURN deployment and CI handoff

Managed account issuance follow-up (2026-10-08): the Cloud account API now has
an independent included relay capability through its existing Catalog/Ledger,
with no model dependency or user-owned issuer. The implementation and operator
contract live in `turing-machines/berry-cloud: docs/TURN.md`. This implementation
does not enable it on this deployment or publish a customer quota.

Before enabling that policy, compare the exact mounted private configuration
with Cloud's `scripts/turn-verify.ts`. For this profile, select `user-quota=4`,
`total-quota=32`, `max-bps=128000`, `bps-capacity=2048000` and the existing listener
ports. Both peers share one original issuance username. Retain the verifier's
nonsecret receipt, inspect the existing container's mount/image/arguments and
qualify actual account-issued credentials through the nominated relay route.
The checker alone proves neither loaded runtime configuration nor media.

Cloud counts bounded credential issuance windows; coturn owns actual allocations.
The pinned source caches authentication keys on established sessions, so REST
credential expiry and `max-allocate-lifetime=600` do not prove hard termination
of an allocation at a call deadline. Berry's normal finite peer lifecycle closes
its original use; aggregate coturn allocation and byte-rate limits contain other
uses. Do not advertise immediate credential revocation or a hard per-call traffic
duration, or recycle measured relay capacity from a local close receipt.

This directory owns the independent `berry-turn-staging` deployment. The machine's
WebRTC component still owns media connections and uses ordinary Secrets custody;
the relay is external infrastructure. There is no account, agent, call or session
manager here. The legacy relay, account services, database, ingress and VPN retain
their existing owners. A backend release must not restart this relay implicitly.

Hosted managed-relay qualification (2026-10-08): the Cloud repository's
`docs/evidence/2026-10-08-hosted-managed-turn.json` records actual account-issued
credentials through private TLS Caddy, native wrtc in gVisor and a browser TLS
peer. Both selected public relay candidates and decoded audio in both directions.
The trial used its own private bridge, coturn issuer/listener/UDP allocation
range and an isolated SSH browser forward; its containers, exact firewall rule
and network were removed. All prior service identities/start times remained
unchanged. This does not qualify an independent browser WAN route, long duration,
a complete hosted machine composition or commercial capacity. The reproducible
opt-in Cloud command is `node scripts/test.ts --host-turn`; its HOSTING document
owns the explicit inputs and remaining deployment requirements.

The real host's UFW INPUT policy must also admit the exact private bridge
listener. An accept rule in a separate nftables table cannot override another
owner's drop. Production rollout therefore requires a reviewed bridge listener
and matching host-firewall admission, preserving the current public owner,
TLS hostname/certificate, relay address and private-peer restrictions.

The user explicitly authorized installation on the existing staging server on
2026-10-07, superseding the earlier local-only qualification scope. SSH uses the
existing `~/.ssh/berry_staging_ed25519` private identity and the pinned public key
in [staging-known-hosts](staging-known-hosts). Never copy the private identity or
issuer into Git, an artifact, a command argument or a CI log.

## Deployed profile

| Item | Selection |
| --- | --- |
| Host | `62.72.5.211`, administrator SSH user `root` |
| Owner directory | `/opt/berry-turn-staging`, root-owned mode 0700 |
| Compose project/service | `berry-turn-staging` / `turn` |
| UDP and TCP | `turn:62.72.5.211:3479?transport=udp` and `?transport=tcp` |
| TLS | `turns:billing.stage.strawberry.ai:5349?transport=tcp` |
| Relay allocations | UDP 50400–50527, separate from legacy 50200–50399 |
| Vendor image | Coturn 4.18.0-r0, exact digest in [compose.yaml](compose.yaml) |
| Custody | `/opt/berry-turn-staging/issuer.secret`, root-owned mode 0600 |
| Limits | 0.5 CPU, 256 MiB, 64 PIDs, 32 total allocations, 4 per username |
| Traffic bounds | 128,000 bytes/s per allocation; 2,048,000 bytes/s total, per direction |

The hostname already resolves to this host and has a publicly trusted certificate.
Only port 5349 is used; HTTP/account routing is unchanged. Caddy remains the sole
certificate issuer/renewal owner. The relay receives a private copy of this one
certificate/key, not access to the Caddy volume. The hourly certificate timer
validates the public trust chain, hostname, remaining validity and matching key, then sends USR2 only
to the separate relay after a change. Its receipt records signal submission, not
proof of a subsequent handshake. Monitor the timer and independently verify TLS.
Dedicated production DNS/certificate ownership remains an explicit rollout choice.

The existing host already allowed a wider UDP range. Provisioning adds only the
selected IPv4 listeners and relay range; it neither claims to narrow that older
policy nor changes another service's firewall rules. Coturn refuses private,
loopback and multicast peer destinations, configures only IPv4 relay addresses, disables TCP relay allocations
and CLI access, and uses bounded TURN REST authorization. TCP/TLS here describes
the client-to-relay connection; the relayed media remains UDP.

The configuration follows the pinned upstream [container contract](https://github.com/coturn/coturn/blob/4.18.0/docker/coturn/README.md)
and [configuration reference](https://github.com/coturn/coturn/blob/4.18.0/examples/etc/turnserver.conf).
USR2 certificate refresh is implemented by upstream [mainrelay.c](https://github.com/coturn/coturn/blob/4.18.0/src/apps/relay/mainrelay.c).
Readiness via `turnutils_stunclient` proves a listener only; authenticated media
qualification is separate.

## Reproduce or update this deployment

Inspect current state before applying a release. The provisioning command retains
the exact existing issuer and refuses an unowned directory, changed profile or
changed generated TURN configuration. It does not rotate custody or adopt legacy
files. Configuration migrations need a reviewed delta; changing `staging.json`
alone is deliberately insufficient to overwrite a live profile.

From the repository root, the verified administrator connection is:

```sh
ssh -i "$HOME/.ssh/berry_staging_ed25519" \
  -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 \
  -o StrictHostKeyChecking=yes -o UserKnownHostsFile=deploy/turn/staging-known-hosts \
  root@62.72.5.211
```

Transfer `compose.yaml`, `staging.json`, `provision.py` and the two systemd units
into the private owner directory through the pinned SSH connection. On the host:

```sh
python3 /opt/berry-turn-staging/provision.py prepare /opt/berry-turn-staging/staging.json
docker compose -f /opt/berry-turn-staging/compose.yaml config --quiet
docker compose -f /opt/berry-turn-staging/compose.yaml up -d --no-deps --wait --wait-timeout 60 turn
install -m 0644 /opt/berry-turn-staging/berry-turn-certificate.service /etc/systemd/system/
install -m 0644 /opt/berry-turn-staging/berry-turn-certificate.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now berry-turn-certificate.timer
systemctl start berry-turn-certificate.service
```

For operational checks, also transfer `check.py`, `berry-turn-health.service`
and `berry-turn-health.timer` to that directory, install those two units under
`/etc/systemd/system`, reload systemd and enable/start `berry-turn-health.timer`.
Run `systemctl start berry-turn-health.service` once to verify activation. The
five-minute check makes no configuration changes and reads no issuer. It checks
the exact Compose owner, container health, verified public TLS handshake and
equality of the served leaf certificate with the validated local copy,
certificate validity exceeding seven days, a successful certificate refresh
within 75 minutes, memory below 85% and fewer than 58 of the allowed 64 PIDs.
The refresh age uses the completed service invocation, including manual runs;
a timer's last trigger does not include an operator's explicit invocation.
Results are bounded JSON in the ordinary systemd journal; failure exits nonzero.
This does not replace authenticated media qualification or send external alerts.

The image must already exist locally or be pulled by its exact digest. Record
source hashes, resolved image identity, container ID and startup time. Compare
unrelated running container identities before/after. Do not use Compose `down`,
`--remove-orphans`, Docker prune, global service restarts or database migrations.
The vendor image's declared data volume is replaced with bounded tmpfs; this
deployment has no anonymous or durable TURN database volume.

To roll back, stop only this Compose `turn` service and disable only
`berry-turn-certificate.timer` and `berry-turn-health.timer`. Retain the issuer and owner directory. Removing
the four specifically added firewall rules is a separate reviewed operation;
never remove the existing wider UDP rule or the legacy relay's listeners.

## CI acceptance inputs and custody

The existing `evals/scenarios/client-audio.ts` version 7 accepts an explicit
external endpoint. `scripts/eval.ts` passes `BERRY_TURN_TEST_ISSUER` only when this
scenario or one of the two declared Gemini conversation scenarios is selected.
Supply its value from the existing staging custody through
a masked CI secret or protected process environment. The local operator copy is
`~/.config/berry/turn-staging/issuer.secret`, outside the repository. Never put
the value into scenario JSON: inputs and source snapshots are retained evidence.

Example TLS input, with an explicitly provisioned Chromium executable:

```json
{
  "chromium": "/absolute/evaluator-visible/chromium",
  "relay": "tls",
  "externalRelay": "turns:billing.stage.strawberry.ai:5349?transport=tcp",
  "nativeRelay": "turn:62.72.5.211:3479?transport=tcp",
  "expectedRelayAddress": "62.72.5.211"
}
```

Run `npm run eval -- run evals/scenarios/client-audio.ts --input INPUT.json
--resource eval-laptop --resource-wait-ms 900000` on this laptop. CI should use
its own explicit host-resource lease. Retain the complete experiment directory,
source snapshot, report and evidence hashes as artifacts. Run these profiles
sequentially: UDP (`relay: true`), TCP (`relay: "tcp"`), TLS (`relay: "tls"`), then
TLS with `invalidCredentials: true`. Change the endpoint scheme, port and
`transport` query to match each profile. The grader requires actual bidirectional
RTP, nominated relay candidates at the specified public address, the observed
relay protocol, mute/end/logout cleanup and inert restored invitations. Invalid
authorization must refuse connection and release capture. No trust-check bypass
or fallback to host candidates is enabled.
`nativeRelay` explicitly selects the separate native endpoint; omitting it uses
the browser endpoint for both peers. It is never an automatic fallback. The
current M106 native dependency lacks ISRG roots in its embedded trust store and
refuses this Let's Encrypt chain. Browser TLS with native TCP is a distinct
qualified profile; the published native dependency's TLS is still unqualified. A native dependency/trust-store
update requires its own Linux/Windows acceptance before enabling native TLS.
Do not disable TLS verification or substitute an expiring test password for that
repair. The original TLS attempts remain retained failures.
The [2026-10-07 source-built Linux candidate](../../components/webrtc/native-build/README.md)
now passes native TLS trust/refusal and short media gates, with its exact binary
and separate implementation identity retained in isolated evaluations. It is not
installed by the ordinary package, and Windows, sustained WAN and rollout remain
open. CI can consume that pinned build recipe and `webrtc-native-tls` trust
scenario; this does not change the deployment example's native TCP selection.
The negative grader additionally requires a received native offer and an answer
created by the browser, so an unrelated native setup failure cannot pass the
invalid-credential check. Run `python3 -m unittest discover -s deploy/turn -p
'test_*.py'` for actual OpenSSL chain/hostname/expiry/key refusal checks.

Use the separate local `relay: "loss"` profile to kill a trial-owned TURN process.
An external trial deliberately has no authority to stop a shared relay. A staging
outage drill must coordinate exclusive service use before stopping this service.

Keep TLS chain/hostname verification as a separate check:

```sh
timeout 15 openssl s_client -connect billing.stage.strawberry.ai:5349 \
  -servername billing.stage.strawberry.ai -verify_hostname billing.stage.strawberry.ai \
  -verify_return_error -brief < /dev/null
```

Both native opening and the browser claim now derive their independent short-lived
credentials through the component's actual issuance paths. Revision 9's native
`issuer` field requires `webrtc-issuer:<installation>` authority; the browser
retains `webrtc-client:<installation>`. Password-based native settings still use
`webrtc:<installation>` and do not confer issuer authority. Native issuance resolves
custody once for each new bounded use; it does not renew or reopen an existing use.

[component.example.json](component.example.json) is a concrete staging selection
for a 30-minute call with explicit native TCP and browser TLS. Its custody names
are proposed examples, not claims that those references already exist. Import
the exact retained staging issuer through the intended machine's ordinary Secrets
owner and component review, retain its import receipt and select those exact
references. Do not repeat an uncertain import or infer a credential from its name.
This deployment does not import secrets into the user's machine or enable a
component. Never save a test's expiring password as permanent setup.

The `gemini-conversation` controlled scenario and `gemini-conversation-live` live
scenario accept the same external endpoints, optional `nativeRelay` and public
address with `milliseconds: 1800000`. Only the live scenario dispatches real Gemini.
They retain bounded network observations every 30 seconds throughout the original
call, requiring the selected public relay pair and increasing RTP counters. CI
must serialize these trials against another deployment activation; simultaneous
read-only trials can use independent evaluation resource slots within relay quotas.
Their complete History and original Usage remain evidence, including unknown
provider charges. A shorter run does not qualify 30 minutes.

For a separate thirty-minute actual-client lifecycle witness, add
`holdMilliseconds: 1800000` to the client input above and run with
`--timeout-ms 1980000`. This profile uses the controlled model and does not repeat
paid Gemini inference. The original browser peer and capture must remain owned
for the full duration with advancing bidirectional RTP. A complete bounded state
trace checks the client's five-second same-peer interruption allowance; it does
not permit reconnects, new capture or gap-free sound claims. The shorter profile
still checks explicit microphone opening, mute, end, logout and inert restoration.

The real thirty-minute staging Gemini trial `berry-eval-hZltQw` completed all
requested provider input and cleanup but failed strict WAN stability on two
`disconnected` observations. Its original failure remains; the exact evidence
and resulting client correction are recorded in the
[duration follow-up](../../docs/CAPABILITY_COMPOSITION.md#native-turn-issuance-and-sustained-wan-qualification-2026-10-07).

## Remaining CI work

The 2026-10-07 retained web-client trials passed: `berry-eval-7eLPez` (UDP),
`berry-eval-i2jeR2` (TCP), `berry-eval-Cl233E` (browser TLS with explicitly selected
native TCP), and `berry-eval-fosJbh` (wrong browser issuer after a valid native
offer). Each lives under `artifacts/e/<trial>/trials/001` with its own source,
report and sealed evidence. Earlier unsuccessful and insufficient trials remain
retained; the current negative grader has the additional native-offer prerequisite.

The final gathering implementation also passed WAN UDP (`berry-eval-3TZNNX`),
trial-owned local relay loss (`berry-eval-RH0dh3`) and the isolated packaged
Windows journey (`berry-eval-f305zl`). The qualified Windows distribution
`d89ea569bb62d5473a711f5dabcc998e27359d31a513ff352a4521126673d435` was delivered
without changing the user's database or custody. Its isolated build passed the
complete check: 1,495 tests, five skips, zero failures. Exact source/evidence
identities and the remaining acceptance boundaries are recorded in
[Capability composition](../../docs/CAPABILITY_COMPOSITION.md#staging-wan-and-bounded-ice-gathering-2026-10-07).

The next CI owner should add a separate infrastructure job with protected SSH
and issuer custody, immutable image/source selection, serialized activation,
authenticated UDP/TCP/TLS acceptance and retained reports. Route the existing
`berry-turn-health.service` failure and certificate refresh failure into the
chosen alerting owner; no recipient or external messaging integration is selected
by this deployment. Add authenticated allocation refusal monitoring alongside
the existing certificate/container checks. A source-triggered backend build must not rotate the issuer,
recreate an unchanged relay or touch Cloud data. Plan issuer rotation and
configuration changes with draining/rollback; existing allocations and credential
expiry are separate facts.

This staging profile establishes only the routes actually tested. Public TLS on
5349 does not qualify corporate networks restricted to 443, every NAT topology,
mobile handover, load capacity or thirty-minute operation through this relay.
The current production-readiness record remains in Capability composition.

The latest client correction was delivered in Windows manifest
`13589ddb5fefb330eb4c7be08e75cbda6ca6992aaa06dcdeda6406e55bd6c73e` after the
complete check (1,517 passed, five skipped) and isolated packaged audio acceptance
`berry-eval-nY3EPW`. It preserves concurrent resource-access changes and user state.
The three-minute instrumented public-relay client trial `berry-eval-qnBrhn` passed
and observed same-peer recovery after a transient loss. The final requested
thirty-minute client trial `berry-eval-hAfElp` stopped around twelve minutes after
a loss exceeded the five-second allowance. Its full event trace is retained.
The host's active VPN and staging-observed egress are recorded in the duration
follow-up; the next sustained gate needs an independently characterized route.
Do not relabel the failed durations, silently change that VPN, lengthen the client
deadline to pass the grader, or repeat paid inference to replace network evidence.

## Native TLS artifacts for the next CI owner

The [native build directory](../../components/webrtc/native-build/README.md)
now contains pinned Linux and Windows source recipes, reviewed CA input,
Windows SDK/compiler inventories, exact patches and license retention. Candidate
Linux SHA-256 is `a984c0d5f9f922e2da79d9695f25edddc826af3b977b83e75fe63f124429a01e`;
Windows SHA-256 is `234b7f2993c778ed88f5b0d11005c071b23cba64d02fef9f0c1a9cf201b4b9cb`.
Both original build receipts say `acceptedForRuntime: false`; they remain
unchanged historical evidence. The 2026-10-09 distribution integration adds an
explicit reviewed selection through `BERRY_WEBRTC_NATIVE_ARCHIVE`, separate
implementation identity and runtime digest verification. It stages only into a
private distribution tree and refuses malformed selections or shared destinations.
The user's installed application has not been switched to these bytes.

The local handoff archive is
`artifacts/webrtc-native/native-tls-candidates-2026-10-07.tar.gz`, SHA-256
`6393d7647f8a2bb91a1c13ec0d7d43932a9b7da2414e07a9a1a20eee44cd4759`
(18,448,737 bytes). Its manifest verifies 45 entries: both binaries and matching
receipts, recipes, licenses, reviewed public CA data, dependency/SDK/compiler
inventories and qualification reports, including the original failing controls.
It contains no issuer or account credentials and performs no activation. It is
not a complete offline source/toolchain cache; the prepared trees and original
downloads remain at the paths recorded in the build guide and receipts.

Windows passed native public TLS and trust refusals, packaged TLS/UDP/TCP media,
and local/TLS waveform playout. Its isolated distribution manifest is
`1f24d2e0e415095738a9747dec3cb6adc818c5fef407d1add2ec4b63e86892b6`.
The prior corrected Windows prebuild remains a failing public-TLS control.
All exact evidence is in the [Windows candidate record](../../docs/CAPABILITY_COMPOSITION.md#windows-native-turn-tls-candidate-2026-10-07).
No paid model request or production-profile test was used for these gates.

The isolated Linux candidate's actual-client thirty-minute TLS trial
`berry-eval-qJoYVu` passed the existing same-peer recovery/lifecycle profile:
61 route/RTP observations, explicit release and inert restoration. Its complete
trace nevertheless contains 27 disconnected intervals, longest 3,630.7 ms,
all recovering within the five-second allowance. This does not qualify stable
gap-free sound, the Windows thirty-minute profile or an independent WAN route.
The candidate record retains the exact source/evidence hashes and original
failed duration attempts; no paid Gemini request was repeated.

The 2026-10-07 shared-checkout `npm run check` passed TypeScript and the 436-file
architecture check, but its test phase retained 1,526 passes, five skips and two
process-exit failures in CLI/composition tests. Their cause remains unestablished;
the attempted sequential rerun did not start while another checkout's suite was
running. See `artifacts/webrtc-native/windows-2026-10-07/check-final-1.log`.
This is not a green complete-distribution check or an artifact admission.

The remaining integration order below applies to deployments selecting the
current Node-side WebRTC endpoint. Electron already supplies the client engine;
this dependency is not required by Gemini's WSS protocol. The
[transport review](../../docs/CAPABILITY_COMPOSITION.md#desktop-engine-and-machine-transport-review-2026-10-07)
records the local PCM alternative and its unimplemented admission/lifecycle work.

1. Retain the reviewed native binaries, build receipts, source/toolchain input
   archives, CA bundle, licenses and evaluation reports in the protected CI
   artifact store. Do not assume a relocated rebuild produces the same digest.
2. Stage only the exact reviewed binary for each supported host through the
   implemented `BERRY_WEBRTC_NATIVE_ARCHIVE` build input. The generated selection
   and `components/webrtc/native.ts` publish its distinct identity and verify its
   digest; a same-version npm package or arbitrary working binary is not
   equivalent. The Windows source candidate bypasses the old PE-backport function.
3. Build the current complete source, retain its distribution manifest, and run
   the ordinary isolated trust, media, playout and compatibility gates. The
   existing user's installation is a delivery destination, never the fixture.
   Respect shared Windows UI leases and relay quotas.
4. Use existing component/update review and State selection for rollout. Keep
   historical Targets exact, report unavailable predecessor implementations,
   and retain custody references without repeated import or grant widening.
5. Complete the characterized thirty-minute route gate and connect infrastructure
   jobs/health failures to the chosen CI and alert owners. The only route currently
   available to this operator is the active VPN; it has not been changed. A test
   on that route does not establish independent-route acceptance.

For Windows dependency trust, run `webrtc-native-tls-windows` with the six public
input fields documented in the build guide, `--desktop` and `--windows-node`.
For packaged media, run `client-audio-windows` with `externalRelay` and
`expectedRelayAddress`; both peers must nominate the chosen relay. Add those
same fields to `webrtc-playout-windows`, with `ffmpeg` and `stream: true`, for
independent received-waveform grading. Supply `BERRY_TURN_TEST_ISSUER` only through
the protected evaluation environment. A shorter successful profile never replaces
the requested duration gate or the retained earlier failures.

## Account-funded desktop acceptance handoff

The Cloud-first path uses the account's managed TURN service. Its issuer stays
in Cloud custody; the application receives only the original bounded native and
client ICE configuration. Do not provision a user's personal issuer to make this
test pass. The private Cloud repository owns supplier policies, finite company
spend authorizations, customer offers and invoice evidence; this relay job must
not generate financial approvals or recycle unresolved supplier holds.

The user explicitly deferred Google Billing Export setup on 2026-10-09.
Continue independent relay and client acceptance without requesting that setup
again. The existing finite company reserve still covers unresolved liabilities;
the deferral does not authorize releasing holds or automatic replenishment.

The Cloud runner provides `node scripts/test.ts --gemini-call-desktop` and the
separate `--gemini-call-desktop-duration`. Both use isolated PostgreSQL, actual
account registration/verification and a controlled upstream, with one admitted
model use and relay issuance. Duration mode admits thirty minutes and requires
its explicit `desktop.duration` marker. Supply the reviewed private relay input
file through `BERRY_CLOUD_GEMINI_CALL_INPUT` and the existing protected issuer
through `BERRY_CLOUD_TURN_ISSUER`. Provider API keys are unnecessary. The runner
returns paths to a readiness document and separate private observer credential
files; retain these within the job's private directory.

The CI launcher acquires the exclusive Windows desktop lease before starting
the fixture, reads its credentials privately into the evaluator's
`BERRY_CLOUD_ENROLLMENT_KEY` and `BERRY_CLOUD_ACCEPTANCE_PASSWORD`, and invokes
the corresponding scenario through `runExperiment` with its prepared runtime.
For manual operation with an already ready fixture and no parent-held desktop
lease, the equivalent CLI entries acquire their own lease:

```sh
node scripts/eval.ts run evals/scenarios/cloud-call-windows.ts \
  --input /private/ready.json --desktop /built/win-unpacked \
  --windows-node /qualified/node.exe
node scripts/eval.ts run evals/scenarios/cloud-call-duration-windows.ts \
  --input /private/ready.json --desktop /built/win-unpacked \
  --windows-node /qualified/node.exe
```

Use a distinct fixture and private profile for each invocation, never both
commands against the same single-use account. The ordinary evaluator also owns
a Windows lease; a launcher reserving it before fixture creation passes its
prepared runtime through the existing `runExperiment` API rather than acquiring
the same lease twice. Do not start an expiring fixture while waiting behind an
unrelated desktop job. Observer credentials are excluded from the application
environment. Signup, model selection, exact agent access review, initial Home
opening, Start and Connect audio occur through the shipped client.

Preserve the source snapshot, distribution manifest, sealed evidence, original
assessment, worker exit receipt, final Cloud accounting and private SQL dump.
Keep the fixture alive until collection completes, then stop only its own
process with SIGTERM and join shutdown. A lost report is not a failed TURN
diagnosis; offline reassessment cannot dispatch media or replace original facts.
The Cloud test supervisor records this explicit SIGTERM as exit 1. Preserve that
status alongside the fixture's `closed.json`, zero active owners and private SQL
dump; neither a supervisor exit code nor a call result alone proves cleanup.
The test window is labeled `Berry — automated call test`. Closing it interrupts
the witness. The evaluator keeps the original Electron child handle after an
external close; `desktop-close-windows` exercises this cleanup independently of
media. The call journey saves its final panel and network/event observations
before screenshot capture and reload. Missing observations remain explicit gaps.
The journey additionally retains `desktop/rtc-diagnostics`: synchronous peer,
ICE and DTLS states before application closure, plus separately timed candidate
pair and consent counters. Its observer permits at most 256 observations, four
pending stats reads and 64 selected stats reports per observation; overflow and
unavailable reads stay explicit. It retains no SDP, ICE username, server URL,
certificate or arbitrary provider error message. A controlled fingerprint
mismatch verifies that the original DTLS failure survives immediate peer closure.
These are evaluator observations, not a new production transport or recovery
policy. A peer `failed` event alone cannot distinguish ICE from DTLS failure;
use the [WebRTC state definitions](https://www.w3.org/TR/webrtc/#dom-rtcpeerconnectionstate)
and [transport/pair statistics](https://www.w3.org/TR/webrtc-stats/#dom-rtctransportstats)
when interpreting them. [Consent freshness](https://www.rfc-editor.org/rfc/rfc7675.html#section-5.1)
belongs to the original transport tuple; continued received media alone does not
prove renewed consent to send.
The duration grader requires contiguous retained input, advancing nominated
public relay RTP, the bounded connection event trace and joined release. It
keeps customer debit separate from the unresolved supplier reserve.

On 2026-10-09 the packaged signup/short-call path passed on Windows manifest
`39abd852d4c79216f79af32c49b0e51ff0c9c663f75bdc99b6f7bd620b122e54`.
The original grader counted a propagated parent Step result as a second model;
its corrected Tool-only assessment passed on the same sealed evidence, and
15 corrupted proofs refused without another dispatch. The separate TCP/TLS
duration trial retained five browser interruptions and ended after 135.01
seconds of input when the existing five-second recovery allowance expired.
It charged 15 confirmed controlled tokens once and preserved the entire company
reserve. This is not thirty-minute acceptance or proof of clean physical sound.
The separate UDP comparison on the same VPN route ended after 1,231.87 seconds
of input. A 0.24-second browser disconnection recovered on the original peer;
later caller closure occurred while the last sampled peer remained connected.
The retained evidence does not identify that final client-side trigger. Both
directions reported packet loss and concealment. The original model and relay
owners joined, with one 15-token charge and the full reserve still held. Neither
transport qualified thirty minutes. The evaluator now captures the final audio
panel and screenshot before reload; it cannot reconstruct the earlier missing
message. Never lengthen the recovery deadline, silently alter the VPN, or turn a
short pass into a long-call claim.

The labeled UDP retry retained a concrete terminal observation after 981.16
seconds of input: browser ICE became `disconnected`, followed by peer
`connectionState: failed`. Two earlier interruptions recovered on the original
peer in 2.23 and 3.39 seconds. Final closure did not wait for the five-second
allowance to expire. This establishes the client's transport failure, not its
underlying cause or an observed `iceConnectionState: failed`. The complete
32-entry evidence set has no collection gaps; panel, event trace, History and
joined cleanup are retained as `berry-eval-cD05Ux/trials/001`, indexed in
`artifacts/evaluations/cloud-funded-2026-10-09/desktop-duration-followup-9.json`.
One model operation, one relay issuance, one 15-token charge and the full held
reserve remain original. The fixture and its database container closed and the
Windows lease was released. The separately user-interrupted preceding trial
remains partial/error evidence and is not classified as a transport failure.
Do not repeat the same duration trial to seek a passing sample. Qualification
needs a discriminating network observation or an independent route before a
new thirty-minute attempt; the only currently available route is unchanged.

Full platform checks and actual-provider/invoice gates remain recorded in
[Capability composition](../../docs/CAPABILITY_COMPOSITION.md#packaged-account-setup-and-operator-preflight-2026-10-09).
Cloud's `docs/DELIVERY.md`, `docs/SUPPLIER_COSTS.md` and `docs/GEMINI_BILLING.md`
own the corresponding private deployment and financial steps. None of these
acceptance commands publishes a production catalog or constitutes a release.
