# WebRTC audio infrastructure

`berry/webrtc-audio@1` revision 10 supplies one `RealtimeAudioResource` per configured
installation. Fresh desktop defaults select it as `rtc` with the managed account
relay configuration for Voice Call. Other installations can select it from the
package catalog. It supplies a task Tool, with no model connection, recording policy or call UI.
The existing finite capture, recording and transcription contracts are unchanged.

## Managed account relay

Revision 10 adds optional `managedRelay: {serviceRevision: ""}`. It uses the
machine's existing Cloud account connection and included relay issuance quota;
the user supplies no TURN issuer or provider key. Empty revision selects the
sole funded relay profile during component activation. An explicit revision
pins that policy. The exact selected policy and account access identity become
part of the Resource identity, so a policy/account change requires ordinary
component review. Omission preserves the prior Resource and Tool identities.

Managed relay excludes manually configured `iceServers`, `client` and `relay`.
Each admitted opening requests one original bounded issuance before starting
native media. Both peers use its same username and deadline. Only the original
peer claim receives browser ICE credentials; ordinary observations retain the
nonsecret issuance ID, enrollment, policy revision and deadline. Failed or lost
issuance never retries or falls back to local credentials. Closing during account
discovery fences activation, and account changes refuse the old Resource.

The Cloud public `/turn` contract owns authentication, Ledger admission,
idempotence and the exact catalog policy. Native and browser owners still own
their original media uses. Credential expiry does not establish remote relay
release: coturn may retain cached authentication for an existing allocation.
Its actual user/global allocation and byte-rate limits remain separate physical
controls. The Cloud operator contract is `turing-machines/berry-cloud: docs/TURN.md`;
the existing staging and CI runbook remains `deploy/turn/README.md`.

The platform study and legacy audit are recorded locally in
[`docs/REALTIME_MEDIA_RESEARCH_2026_10_06.md`](../../docs/REALTIME_MEDIA_RESEARCH_2026_10_06.md).
The ordered follow-up belongs to Capability composition section 27; Streams owns
the cross-family requirements. Those documents follow the repository's existing
ignore policy. This tracked README describes the executable slice independently.

## Ownership

- The installed Component validates settings and owns the supplied transport.
- The transport is also its Services driver. Its identity includes the configured
  ICE scope and limits; its binding additionally pins the implementation profile
  and native package. It holds only actual opening/live connections.
- Services persists intent before native allocation and retains bounded terminal
  evidence in its existing State record. An opening request retry returns that
  same record, including after completion or failure. No peer is reconstructed.
- Each connection owns one disposable process, one libwebrtc peer, one duplex
  audio transceiver and bounded PCM/control queues. Component close joins them.
- `<installation>.open_audio` opens a task-scoped use under the ordinary child
  call, its Port and shared execution limits. It is separately granted. The
  existing transport map owns that connection; there is no duplicate Services
  record for a use that cannot outlive its call. A ready Port event contains only
  the exact call/resource reference. The machine-authorized channel accepts
  offer/answer/cut with that reference; SDP never enters recorded Port messages.
- A model attachment resolves both child calls from the admitted sender's frozen
  invocation and verifies the complete original transport Target. The actual
  connection permits one exclusive reader/writer lease. Old producers are fenced
  by output generation; direct frame access is refused during that lease. Model
  loss releases the lease; transport loss stops inference without reconnecting.
  Closing an attachment and closing the task transport remain separate actions.
- The `realtime-audio` HostChannel projects those owners through the existing
  authenticated machine API. It owns no session registry, credentials or journal.

The backend is the optional, lockfile-pinned `@roamhq/wrtc@0.10.0` package. Native
code loads only in the child. The fork describes libwebrtc M106; its published
Node 20/22 matrix is not a Node 24 guarantee. Linux x64 and the corrected Windows
x64 prebuild are exercised under Node 24.21.0 by their isolated media witnesses.
Other published prebuilds require
their own runtime acceptance. Desktop staging selects npm's target OS/CPU and
checks for the corresponding package instead of accidentally shipping the build
host's binary. Windows ARM64 has no prebuild in this release.

Native libwebrtc owns ICE, DTLS/SRTP, Opus, RTP/RTCP, codec resampling, jitter
playout and concealment. Berry does not implement another RTP jitter buffer.
OS capture, render, device privacy and acoustic echo cancellation are separate
owners; decoded remote audio is not evidence of a physical microphone.

## Installation and owner API

A minimal explicit machine package selection is:

```yaml
packages:
  - package: berry/webrtc-audio@1
```

Defaults are `{iceServers: [], relay: false, maxSeconds: 300, maxConnections: 4}`.

Revision 6 adds optional `taskMaxSeconds` from 1 to 1,860, no greater than
`maxSeconds`. Omission retains the original 300-second task Tool contract and
complete Target. A longer task allowance is an explicit installation selection
with a distinct Target, not an automatic extension of old work. The
[Gemini call assembly](../../examples/machines/gemini-call/machine.yaml) selects 1,860 seconds
for a 30-minute input allowance plus setup/cleanup. BrowserAudio also observes
the original execution/source deadline and ICE expiration. Model checkpoints
never reopen this transport or its microphone.
There are no implicit public STUN/TURN endpoints. Explicit `iceServers` entries
have `{url}` for STUN or `{url, username, secret}` for TURN. `secret` is a custody
reference authorized for `webrtc:<installation-id>`, resolved only for a new use.
The configured endpoint, username and secret reference are settings; the password
is sent only to the native process over private IPC. A live peer keeps that
credential until close. No credential values enter service configuration or SDP
diagnostics. `relay: true` requires a configured TURN endpoint. Each remote
client also needs a compatible ICE configuration. Relay candidates cannot pair
with remote mDNS host candidates: a browser supplying only those candidates is
insufficient. Never disable its IP privacy or publish the installation's custody
credential as an implicit workaround. Revision 4 adds optional client provisioning
under the original admitted peer claim, described below.

Read `/resources/realtime-audio` with the machine bearer to obtain exact
`component`, `id`, `identity`, driver and binding observations. POST operations:

| Action | Required fields beyond `action` | Result |
| --- | --- | --- |
| `open` | `component`, `resource` (the resource ID), `identity`, `requestId`, `name`, `seconds` | Original Services record; running means allocation, not connection |
| `offer` | `service` | One gathered `{type: "offer", sdp, track: "audio", mid}` |
| `answer` | `service`, `sdp` | Native acceptance of the peer answer, not proof of media delivery |
| `cut` | `service` | Acknowledged new output generation |
| `stop` | `service` | Durable stop intent and joined local release |

An offer can be requested once. The peer must accept the exact named MID as
`sendrecv`, with one audio media section; video and data channels are not part of
this profile. ICE is gathered into one finite offer/answer candidate set. Each
side waits for completion for at most seven seconds; a nonempty observed set can
be published at that bound even when another interface is still gathering. Empty
sets refuse. Native `offeredIce` reports candidate count, observed gathering state
and whether the bound fired, without retaining SDP or credentials. Later candidates
are not signaled, so this does not provide full trickle ICE or claim all possible
routes were tried. Revision 8 changes the complete implementation Target; old
preparations are never aliased. SDP is capped at 64 KiB;
there is no trickle, renegotiation, ICE restart or retry of uncertain negotiation.
The [WebRTC local-description contract](https://www.w3.org/TR/webrtc/#dom-rtcpeerconnection-localdescription)
includes candidates collected so far. This implementation deliberately snapshots
that set at its existing bound; it does not claim the incremental signaling of
[Trickle ICE](https://www.rfc-editor.org/rfc/rfc8838).
An HTTP response lost after offer creation requires inspecting/stopping that use
and explicitly opening another. SDP includes ephemeral access material and is
never retained in Services or returned by the observation endpoint.

The machine bearer is administrative authority. A service ID is not participant
authorization. Future guest, agent or federated participation requires its own
narrow admission contract. This endpoint does not bypass the client account gate
or claim to replace server authentication.

## PCM contract and bounds

After Services admission, a trusted native composition can retain the exact
`resource.connection(service.id)` handle. The JSON channel does not carry PCM.
`receive(signal)` permits one waiting reader and returns owned decoded PCM or
`undefined` after close. Its `done` promise and terminal observations distinguish
normal closure from failure. A cancelled read does not stop the connection.

Frames carry a logical track, observed format, monotonically increasing sequence,
format epoch, position in sample frames within that epoch and local monotonic
receipt time in milliseconds (`process.hrtime`, shared by the two host processes).
These are not RTP timestamps, capture times, History positions or speaker claims.
Sequence counts also cover worker delivery drops. Format changes reset position
and increment epoch. Native decoded samples can include concealment; optional RTP
statistics are reported only when actually supplied, with their observation time.
They are not used to manufacture exact capture gaps or packet provenance.

`write(samples, generation)` accepts one 10 ms / 480-sample mono PCM16 frame at
48 kHz. Acceptance means local queue admission. It does not mean sent, played or
heard. The caller retains no writable access to queued bytes. Native submission
uses an exact-sized allocation because V8 IPC can deserialize a typed array as a
view inside a larger backing buffer, which this addon rejects.

Revision 7 changes the transport implementation Target; retained predecessors are
not aliases. `writable(generation, signal)` waits for local queue capacity without
reserving or submitting a frame. `drain` joins queue release in that generation,
not native success, network delivery or physical hearing. An exclusive attachment
keeps at most eight frames outstanding (80 ms), pacing conversion from these
credits instead of a second timer. Cut, close and cancellation wake waiters;
a waiting renderer rechecks its generation before submitting samples.

| Boundary | Bound and overflow behavior |
| --- | --- |
| Worker to host decoded PCM | 16 credits across IPC plus the host queue; no credit drops new frames with counters |
| PCM freshness | Frames older than 200 ms are discarded before host delivery/native output, with counters |
| Host to worker output | At most 20 outstanding frames, including IPC and the worker queue; excess returns `full` |
| Native output clock | Monotonic 10 ms deadlines; at most three due frames per wakeup; longer pauses count missed ticks and submit at most one frame; empty output submits silence |
| Control | Two outstanding requests, 10-second deadline; cut calls share an in-flight acknowledgement |
| Observation | One unacknowledged stats message, sampled at most once per second |
| Lifetime | Configured wall duration, at most 3,600 seconds, including negotiation |
| Host liveness | One heartbeat in flight; 3-second worker/host timeout |
| Cleanup | 3-second graceful process allowance, then termination of that exact child; a further 3 seconds bounds waiting for exit |

These are Berry-owned queue bounds. They do not certify every internal native
allocation, hard realtime scheduling or adversarial network behavior. Maximum
connection count (default four, at most eight) also bounds process allocation;
the existing Services admission/retained-record limits still apply.

`cut()` immediately increments the host generation and rejects old producers.
Its acknowledgement means the worker discarded its older queued frames. Native,
network and remote device buffers cannot be retracted. Subsequent output requires
the new generation. Local silence, expired output and receive pressure remain
separate observations.

## Termination and evidence

Services stores the original configuration and optional bounded `result` after
completion or explicit stop. The result contains final worker counters when
received, the last actually observed RTP fields, local admission/delivery counts,
the observed first connection time, MID and confirmed/unconfirmed process release.
No audio recording is implied. Periodic observations remain disposable.

An unexpected worker exit without a terminal message leaves media completion
unknown even when process exit confirms local resource release. Host loss closes
the child on IPC disconnect or missed heartbeat; reopening Services cannot infer
that lost final report and never allocates a replacement. A failed diagnostic
producer cannot turn confirmed cleanup into an invented successful media result.

Revision 3 makes task audio retain `error`, `cleanup` and the original connection
`observation` when its use fails. A failed Tool result describes that failed use;
missing terminal media coverage stays unknown inside its observation. It does
not turn a joined native process into proof of successful media delivery. The
task binding has a new implementation identity; existing accepted Targets are
not aliased or silently updated. The native driver/Services identity is unchanged.

## Verification

```sh
node --test tests/realtime-audio.test.ts tests/services.test.ts
npm run eval -- run evals/scenarios/realtime-audio.ts --input /path/to/input.json --resource eval-laptop
```

The evaluation input names `chromium`, a provisioned browser executable inside a
dependency directory visible to the isolated trial. The harness must not expose
the user's home or desktop to satisfy that path. The scenario retains the browser
binary digest, full History, decoded synthetic waveforms, frame facts, pressure,
cut, explicit stop, restart and actual child-process-loss receipts. An independent
grader measures both signal frequencies. The muted headless browser uses an
active audio element to pull its remote renderer; an analyser alone returned
zero decoded samples on the tested Chromium despite incoming RTP packets.

The original witness is infrastructure acceptance for synthetic direct media.
The version 4 `audio-attachment` scenario adds a host-local coturn process and
requires an observed relay-to-relay candidate pair, decoded input/output tones
and the published continuous prompt composition. Its loss mode stops that exact
process and checks bounded original-use termination, unknown unfinished cost
and no replacement connection. See [evaluation setup](../../evals/README.md#run).
Physical audio, representative network impairment, WAN/NAT, TURN over TLS,
macOS/native mobile qualification, browser reconnect policy and
multiparty routing remain separate gates. The browser participation slice below
adds explicit shared-client controls. The component is not enabled in
the user's saved machine by this change.

Revision 5 repairs the Windows x64 prebuild's LLVM delay-load ABI defect using a
deterministic build-time backport of upstream LLVM #149521. Both complete input
and output binary hashes are pinned. The component and child refuse unqualified
Windows bytes. The corrected digest changes Windows implementation identity;
non-Windows Targets are preserved exactly. No codec value, warmup call or binding
alias masks the defect. See [native build provenance](native-windows.md).

The isolated packaged Windows journey passed under Node 24.21.0: first-call
capabilities, worker readiness, explicit synthetic microphone activation, native
RTP in both directions, mute/end, confirmed process release and inert stale
invitations. The source files were compared with the manifest-pinned artifact.
Original failed trials remain retained. This establishes the synthetic Windows
protocol path, not physical microphone/speaker behavior or WAN quality.

## Browser participation

The `realtime-audio` HostChannel accepts a recorded `source: {executionId,
recordId}` for `resolve`, `claim`, `offer` and `answer`. Only `resolve` is read-only.
The other operations require the browser's bounded `participant` ID; the live
connection owns one claim, and negotiation requires the same participant. This
ID is correlation under the admitted machine bearer, not a public access token.
The source is resolved from recorded forwarding and the exact original audio
Target; a supplied `audio.ready` JSON object alone is insufficient.

The shared browser client claims before requesting its microphone. It sends
connected/close to the composition's resolved Port using ordinary stable message
IDs. It owns local tracks, the peer and playback, and stops them on view exit,
logout, terminal media/observation loss or expiry. A transient `disconnected`
state keeps the original peer for at most five seconds, reports the interruption
and preserves mute. Repeated events do not extend that monotonic deadline;
`failed`, `closed`, expiry or explicit exit release immediately. Same-peer recovery
does not repeat signaling, capture or the composition's `connected` command.
A delayed permission result cannot
reopen capture. No signaling or model input is replayed. Local release is shown
separately from remote command admission/completion. Without a client ICE profile,
the client uses host candidates. The component's custody values are never returned.

An optional `client` setting supplies explicit browser ICE endpoints:

```yaml
client:
  iceServers:
    - url: turn:relay.example.com:3478?transport=udp
      secret: TURN_CLIENT_ISSUER
  relay: true
  ttlSeconds: 120
```

The TURN server must support coturn's TURN REST HMAC-SHA1 formula and hold the
same authorization secret. `secret` names existing custody, authorized separately
for `webrtc-client:<installation-id>` through ordinary component review. This is
the issuer secret, not the installation's native TURN password. Native endpoints
can use `iceServers`, `username` and their own `webrtc:<installation-id>` password
grant. Revision 9 also supports native TURN REST issuance:

```yaml
iceServers:
  - url: turn:relay.example.com:3478?transport=tcp
    issuer: TURN_NATIVE_ISSUER
relay: true
maxSeconds: 1860
taskMaxSeconds: 1860
maxConnections: 4
```

`issuer` requires the separate `webrtc-issuer:<installation-id>` custody grant;
it excludes `username` and `secret`. Each native opening resolves its configured
authority and derives a fresh password before allocating the use. Its expiry is
the requested native lifetime plus at most 30 seconds of clock-skew margin. No
expiring password is saved as permanent configuration, and an old password/client
grant never grants native issuance. Cancellation fences delayed custody results.
Native and browser issuance remain independent even when the operator explicitly
selects the same underlying issuer value. STUN entries contain only `url`.
Revision 9 requires ordinary component review and has a distinct implementation
Target; no existing preparation or installed permission is silently widened.
There is no implicit public server or renewal of an already opened use.

The connection reserves its one peer claim before asynchronous custody access.
It returns freshly derived `iceServers`, `iceTransportPolicy` and `expiresAt`
only in that claim response. Competing claims cannot issue another credential;
failed issuance closes the original use. Closure and cancellation fence late
publication. Read/resolve and History contain no derived credentials or issuer
values. Usernames contain an expiry and random suffix, without account/call IDs.

Credential validity is at most the configured 30–1,890 seconds, also capped by the
original source's remaining allowance plus 30 seconds of clock-skew margin. The
browser caps its use by this expiry and its existing source/execution allowance.
There is no renewal. A derived credential is bearer authority for that relay;
it is not cryptographically bound to one call or IP. Credential expiry and local
close do not prove remote allocation release. Relay ACLs, quotas, allocation
lifetime and issuer-key custody remain deployment responsibilities.

Adding this optional profile changes resource identity through its settings.
Omitting it preserves the complete captured revision-3 task Target, checked by a
retained predecessor fixture. Revision 4 still requires ordinary package update;
there is no alias, permission widening or modification to default installations.

`evals/scenarios/client-audio.ts` exercises the actual web build through the normal
account gate with a controlled account/model peer, Chromium's fake microphone and
native WebRTC. It verifies bidirectional RTP, explicit capture, mute, end, logout,
History restoration and stale invitations. It does not qualify physical audio,
real model recognition, WAN, native mobile or a shipped Windows artifact. Its
relay modes use an isolated coturn, dynamically issued client credentials and
independently observed nominated candidates. Negative credentials and relay loss
have distinct retained outcomes. See the evaluation README for invocation and
retained evidence.
