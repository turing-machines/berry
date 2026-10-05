# Native audio device components

The abstract Device contract lives in `machine/device.ts`, independently of
Component. AudioCapture in `machine/audio.ts` is a narrow operation interface.
Installed suppliers own discovered Device objects; each NativeAudioDevice owns
its input access and finite capture. Removing that access does not destroy the
OS device. There is no device manager, second inventory or recording journal.

| Package | Implementation and requirements |
| --- | --- |
| `berry/windows-audio@2` | WindowsAudioComponent and the package-owned WASAPI helper. A Windows desktop build compiles `wasapi.cs`; runtime never compiles or downloads code. |
| `berry/alsa-audio@1` | AlsaAudioComponent and `alsa.py`, using `/usr/bin/python3` and `libasound.so.2` on Linux. Capture selects an explicit ALSA PCM endpoint; no default fallback or XRUN reopening. |

Both packages reuse NativeAudioComponent, NativeAudioDevice and AudioHelper for
the bounded native-helper protocol. That is optional implementation reuse, not
a superclass that third-party devices must inherit. A vendor can implement
Component, Device and its narrow interfaces directly through `components/sdk.ts`.
macOS capture is not implemented or implied by the common contract.

The machine selects packages from configuration. The default assembly uses
`platforms: [win32]` and `platforms: [linux]` to choose initial packages; resolved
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
100-nanosecond units. ALSA records delivered-client sample offsets and monotonic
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
can produce different bytes from the same source; rebuilding can require explicit
resource review. Old `sources`/capture-v1 implementations are removed rather than
kept behind a compatibility facade; exact unavailable historical bindings remain
observable and must not silently resolve to capture-v2.

Control/History retain the complete finite outcome, including samples and
provenance. A composition passes retained PCM to a separately granted finite
transcription operation in ModelCatalog. No special ASR scheduler, media Port,
grant store or content journal is introduced. Continuous sessions require their
own contract and are not supplied by this finite operation.

The reusable [capture/transcription bundle](../../bundles/audio-capture/README.md)
connects these operations with an explicit conservative policy: completed capture,
confirmed stop/drain and no reported discontinuity before ASR. That policy belongs
to the composition; the resource retains partial evidence for other permitted uses.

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
Physical capture, unplug, privacy revocation, representative ASR quality, macOS
and continuous media require separate native witnesses.
The dated results and exact artifact identities belong to the
[execution record](../../docs/CAPABILITY_COMPOSITION.md#21-audio-execution-research-and-finite-asr-acceptance).
