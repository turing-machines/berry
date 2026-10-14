# Native audio device components

The abstract Device contract lives in `machine/device.ts`, independently of
Component. AudioCapture in `machine/audio.ts` is a narrow operation interface.
Installed suppliers own discovered Device objects; each NativeAudioDevice owns
its input access and finite capture. Removing that access does not destroy the
OS device. There is no device manager, second inventory or recording journal.

| Package | Implementation and requirements |
| --- | --- |
| `berry/windows-audio@3` | WindowsAudioComponent and the package-owned WASAPI helper. A Windows desktop build compiles `wasapi.cs`; runtime never compiles or downloads code. |
| `berry/alsa-audio@2` | AlsaAudioComponent and `alsa.py`, using `/usr/bin/python3` and `libasound.so.2` on Linux. Capture selects an explicit ALSA PCM endpoint; no default fallback or XRUN reopening. |
| `berry/avfoundation-audio@1` | AVFoundationAudioComponent and the build-time Swift helper on macOS. Explicit capture-device UID, validated decoded PCM, finite/segmented use, bounded output and OS consent. Native compilation/hardware acceptance remain unverified in the Linux preparation environment. |

Both packages reuse NativeAudioComponent, NativeAudioDevice and AudioHelper for
the bounded native-helper protocol. That is optional implementation reuse, not
a superclass that third-party devices must inherit. A vendor can implement
Component, Device and its narrow interfaces directly through `components/sdk.ts`.
The macOS supplier is a separate native implementation. Its source is prepared;
the common contract and passing Linux tests do not prove it compiles or captures
on a Mac. See the [macOS ledger](../../clients/desktop/MACOS.md) for exact native gates.

The machine selects packages from configuration. The default assembly uses
`platforms: [win32]`, `platforms: [linux]` and `platforms: [darwin]` to choose initial packages; resolved
selections persist in the existing State owner. Existing selections and removal
tombstones survive changed defaults. There is no runtime OS-to-provider switch.
Explicitly selecting an unsupported package reports its activation as unavailable.

## Discovery and capture

Each installation contributes `<id>.devices` and `<id>.capture`. Installing a
package grants neither operation. `devices({})` explicitly refreshes the supplier's
inventory without recording. It returns `component`, `at`, `complete`, `refresh`,
`detail` and device descriptions. Each description contains a `device.reference`,
environment and dated observation. Common Settings shows the same objects and
has an explicit read-only refresh action. An empty cached list alone proves no
complete scan; discovery receipts state completeness. Initial discovery is best
effort, so a later explicit refresh can observe recovery.

The same supplier also refreshes every 60 seconds while active. Its existing
single-flight scan coalesces explicit and periodic requests. Shutdown cancels the
timer and joins any original scan. `resourceObservation` retains scope, time,
completeness and failed/unobserved status for management and prompt readers;
those readers do not initiate discovery. Failed initial enumeration remains
incomplete even with no supplied devices. This is polling, not an OS hotplug
watch, and discovery still neither opens capture nor grants device use.

Pass the exact returned reference into the separately granted capture operation:

```json
{
  "device": {
    "component": "microphone",
    "id": "<observed local device ID>",
    "identity": "<observed access scope identity>",
    "instance": "<observed live instance ID>"
  },
  "samples": 160000
}
```

The example assumes the package was installed with `id: microphone`. Display
names and native endpoint strings are not sufficient references. Instance IDs
change after observed removal and rediscovery or supplier reopening. They prove
neither physical incarnation nor permission. A source in another installation or
environment cannot be selected through this reference. New work must discover
again after invalidation; previous results remain unchanged.

Configuration supplies `endpoints` (allowed native locator strings, empty for all
eligible observed inputs) and `maxSamples` (1–240000). Descriptions expose the
locator for explicit configuration. Defaults come from the package; State retains
overrides through ordinary component management. Native discovery is bounded to
128 inputs, and incomplete or failed observations never imply absent hardware.
There is no hotplug watch; availability can change between observations. Opening
revalidates the exact logical endpoint and never substitutes another one.

## Finite profile and ownership

The finite profile is PCM16 little-endian, mono, 16000 Hz, at most fifteen seconds.
Each Device permits one active capture, while independent devices may capture
in parallel under the machine's existing limits. WASAPI shared mode can coexist
with other Windows clients. ALSA sharing depends on the selected PCM/plugin; a
Berry-local exclusion does not reserve hardware against unrelated applications.

Complete means the requested sample count plus confirmed stop and drain. It does
not mean gap-free audio. Partial outcomes retain exact available bytes and original
packet observations. A detected gap, reported silence and timestamp validity are
separate facts. Stop request, confirmed stop, drained client data and History
admission are different boundaries. An uncertain drain leaves the discarded-tail
count as an observed lower bound. The original backend name is returned with
the segment, rather than trusting caller-supplied presentation.

ALSA confirms stopping after drain only when the native state is SETUP or
DRAINING. `-EAGAIN` alone does not prove stopping. Successful cleanup drop may
confirm stop while drain remains unknown. Reply validation rejects contradictory
receipts, including retained samples from a supposedly not-started use or confirmed
drain without confirmed stop. Such replies cannot become successful captures.

WASAPI records capture-client positions and QPC observations converted to
100-nanosecond units. Raw WASAPI device-position units must not be equated with
retained 16 kHz sample offsets after OS conversion; no rate mapping is attested.
ALSA records delivered-client sample offsets and monotonic
read-completion times, with `timestampValid: false`: these are not hardware sample
timestamps. Actual ALSA PCM parameters are checked after negotiation. Neither
backend claims physical-source identity, undocumented routing continuity or a
clock synchronized with History. The segment includes explicit clock descriptions.

Native client buffers are bounded to one second, retained audio to 480000 bytes,
packet observations to 4096, helper output to 2 MiB and diagnostics to 8 KiB.
Cancellation asks the owned process to stop, then terminates it after a bounded
grace period if needed. Component close withdraws devices and joins its owned IO.
Lost, malformed or oversized replies remain uncertain; there is no automatic
re-recording or replay. An earlier physical interval cannot be recovered by
opening a new capture. ALSA overrun or disconnect ends the original use rather
than invoking automatic native recovery.

AudioHelper verifies accepted executable/source digests before dispatch. Windows
also checks its native host scope; the Linux helper derives scope from the host,
selected ALSA configuration roots and loaded library. These checks do not attest
all transitive native plugins or physical hardware. The current Windows compiler
can produce different bytes from the same source. Local desktop builds verify the
installed distribution and retain its exact helper when `wasapi.cs` is unchanged.
`BERRY_DESKTOP_NATIVE_SOURCE` can name an explicitly qualified distribution instead;
its complete manifest and matching source are checked before reusing the binary.
Fresh builds compile the helper; changed source requires new resource qualification.
Old `sources`/capture-v1 implementations are removed rather than
kept behind a compatibility facade; exact unavailable historical bindings remain
observable and must not silently resolve to capture-v2.

Control/History retain the complete finite outcome, including samples and
provenance. A composition passes retained PCM to a separately granted finite
transcription operation in ModelCatalog. No special ASR scheduler, media Port,
grant store or content journal is introduced. Continuous sessions require their
own contract and are not supplied by this finite operation.

## Task-scoped continuous recording

The separate `berry.audio-recording@1` interface supplies `<id>.record` when
the installation configures `recording: {maxSeconds, segmentSamples}`. Defaults
allow 300 seconds of PCM with a segment target of 48000 samples. Configuration
permits 1–3600 seconds and targets of 16000–224000 samples. `maxSamples` continues
to limit only finite capture. One device excludes overlapping finite and
recording uses; independent devices retain their own ownership.

Invoke `record({device, seconds})` with the exact reference. The Tool owns an
input/output Port under ordinary Control admission. Its output messages contain
`{sequence, offset, segment}`: zero-based ordered sequence, delivered PCM sample
offset, and the existing AudioSegment with original bytes, clocks, flags and
the recording call's `use` ID. A segment finishes its current native packet,
so its size can exceed the target by up to one native buffer, never exceeding 240000 samples
in total. The last segment may be shorter. The native device is opened and
started once for the whole call, not once per segment. Finite and recording
operations use the same native acquisition implementation on both platforms.

Send `{stop:true}` to that Tool call's input Port for an early stop. Once admitted,
the control reaches native shutdown independently of output delivery. Recording
that input still requires working History; a stalled output admission also has
its own deadline that stops the producer without awaiting storage. Early stop retains a partial requested
interval; inspect `stop` and `drain` separately. Execution cancellation, component
closure and native invalidation also terminate the use. `seconds` requests PCM
duration, not wall-time coverage. Native acquisition has a wall-time allowance
of that duration plus three seconds, with separate helper/process cleanup bounds.

The final result reports status, reason, stop/drain, discarded native tail,
admitted segment count and admitted sample count. Earlier segments live in
History through their Port messages and are not recopied into the final result.
Native positions are unchanged; offsets only establish adjacency in the delivered
PCM timeline. No synchronized clock mapping, erased startup flags or synthetic
gap recovery is implied.

Native output has two queued frames, one writer frame and one acquisition buffer;
terminal output has one slot. The host allows one in-flight admission and two
pending frames, each at most 2 MiB, plus one bounded incomplete frame. Each native
segment has at most 4096 packet observations and at most 480000 PCM bytes. These
bounds include transient serialization copies, which remain proportional to one
bounded frame. History admission has a two-second observation deadline: expiration
stops capture and leaves any unresolved admission uncertain, never repeated.
Port lifetime quotas bound retained data. Pressure causes stop/refusal of further
delivery, not silent drop-oldest, unlimited queuing or blocking native acquisition
on History. Previously admitted segments remain inspectable after an error.

This is a bounded recording tied to its admitting execution. It is not an
unattended Service, automatic ASR pipeline, arbitrary media transport or durable
native session. Host loss leaves uncommitted tail uncertain; reopening History
does not reopen the microphone. Those broader lifecycles need separate evidence.

The recording operation and settings change the package's behavioral descriptor,
so the packages use new revisions. Reusing the previous revision would violate
ComponentManager's exact descriptor check. Existing installations update through
ordinary component review/application, retaining overrides and identity; changed
defaults do not overwrite accepted selections. There is no legacy implementation
alias or silent substitution of historical executable bindings.

The reusable [capture/transcription bundle](../../bundles/audio-capture/README.md)
connects these operations with an explicit conservative policy: completed capture,
confirmed stop/drain and no reported discontinuity before ASR. That policy belongs
to the composition; the resource retains partial evidence for other permitted uses.

The [recording/transcription library](../../bundles/audio-recording/README.md)
instead reads retained segments while one recording remains open and dispatches
bounded windows of independent finite ASR calls. It selects an explicit gap and
backlog policy, preserves original outcomes, and publishes results in source
order. Its generic owned-call IO belongs to Communication; recording resources
contain no recognizer, transcript accumulator or inference retry policy.

## Verification scope

`tests/device.test.ts` checks the generic base without audio assumptions.
`tests/audio-capture.test.ts` checks independent implementations, per-device
parallelism, incomplete/duplicate discovery, invalidation, acquisition races,
changed code, partial/lost results, cleanup and capture-before-ASR evidence.
It also runs real libasound against a private synthetic PCM configuration on
Linux; it opens no host microphone. `tests/component-capabilities.test.ts` acquires
an independent multi-interface sensor package, installs two instances, refreshes
only one and removes it while retaining accepted work. Configuration tests cover
host conditions and one portable installation name.

The packaged Windows management journey checks real enumeration and device UI
refresh without recording. `evals/scenarios/audio-native.ts` checks exact known
speech through real ALSA and local Parakeet, with independently graded retained
bytes and text. It uses a private file PCM, not a physical microphone. The Python
lifecycle witness injects PCM state/return failures into the real helper algorithm.
The explicit `audio-device` Windows evaluation exercises a selected physical
microphone, concurrent-use refusal, cancellation with a late native receipt and
isolated backend loss. It does not disable the host device or change OS privacy.
Known native endpoint invalidation withdraws the Device reference; explicit
rediscovery supplies a new instance. Unknown failures and XRUN do not establish
physical removal. The WASAPI algorithm also has controlled COM fault witnesses
for start, release, stop, invalidation, packet limits and tail drain.
`tests/audio-recording.test.ts` covers task-scoped intermediate retention,
independent implementation, explicit stop and uncertain interruption. Native
fixtures check one acquisition across segments and bounded output queues.
`evals/scenarios/audio-recording.ts` checks the corresponding Windows path.
Physical unplug, privacy revocation, representative ASR quality, Linux hardware,
macOS, unattended recording and synchronized media require separate witnesses.
The dated results and exact artifact identities belong to the
[execution record](../../docs/CAPABILITY_COMPOSITION.md#21-audio-execution-research-and-finite-asr-acceptance).
