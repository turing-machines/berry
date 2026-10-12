# Gemini Live

`berry/gemini-live@1` revision 6 is an optional model provider. It supplies
`SessionResource` for `gemini-3.8-live` through the official `@google/genai@2.27.0`
SDK. It is not installed by default. The selected credential uses the existing
Secrets owner and `model:<installation ID>` destination; one-time environment
import accepts `GEMINI_API_KEY` or `GOOGLE_API_KEY`. A selected secret never falls
back to another key. ModelCatalog retains the exact descriptor and credential
revision, and checks the original access before every admitted continuation.

The original `audio` profile accepts text and produces **retained speech**, with the
provider's output transcript. This is not a text-only model. It does not open a
microphone, speaker, WebRTC transport or provider-side tool executor. Those need
the separate scoped media attachment contract described below. Agents remain compositions: each
prompt declares its model/settings/tools in frontmatter and its instructions in
the body. For example, with an independently declared `lookup` routine or Tool:

```yaml
---
name: voice
description: Read an observation and speak a brief answer.
model:
  provider: gemini-live
  id: gemini-3.8-live
  max_output_tokens: 512
  voice: Aoede
tools: [lookup]
---
Call lookup to obtain the observation. Speak one brief sentence using its result.
```

The host must supply/grant `gemini-live-audio`, `machine.call.read`, `machine.call.send` and the
required external tools. Installation IDs qualify the connection name. Preparation
is authoritative. The native routine returns the transcript after joined close;
its model-call evidence retains the speech and original SDK messages in Content.
`metadata.retained` refers to `{events, audio}`: `events` references encoded SDK
JSON, and `audio` contains the PCM format, sample count and a base64 Content
reference. No playback or human hearing follows from retaining those bytes.

## Ownership and bounds

- One ordinary model invocation owns one SDK worker, socket and provider context.
  It occupies one Tool slot. Commands/tools require additional ordinary capacity;
  a prompt with one leaf tool runs with three slots in the controlled witness.
- Setup declares AUDIO, output transcription, disabled automatic activity
  detection, and explicit BLOCKING functions. Google's setup acknowledgment does
  not echo the configuration; the ready observation preserves that distinction.
  SDK callbacks propose functions; only the calling composition executes them
  through Control with retained exact Targets and grants.
- Text starts one billed provider turn. A tool batch is a semantic yield inside
  that turn. Usage keeps the initial sender's dispatch pending until the final
  `turnComplete`; admitted tool results continue that same receipt. Each command
  still requires its own original sender provenance and current model authority.
  Closing, cancellation or losing authorization mid-turn leaves charge unknown.
- The use allows 120 seconds and 16 semantic responses. Requests are at most
  32 KiB, instructions 16,384 characters, commands 64 KiB and functions 16.
  Responses have a 45-second wall; setup has 15 seconds. These are explicit
  adapter bounds, not assertions about the provider's maximum capacities.
- Output is mono little-endian PCM16 at 24 kHz, at most 1,048,576 samples per
  semantic batch. SDK events are bounded to 256 KiB each, 8 MiB and 4,096 events
  per use. Unacknowledged worker delivery is at most 32 messages / 1 MiB. The
  SDK has its own socket buffers inside a worker with a 128 MiB V8 heap allowance;
  that heap limit is not an OS process memory quota.
- Content admission has a two-second deadline. Large audio travels to Content;
  the semantic Port contains references, transcripts and bounded observations.
  Partial observed SDK events are retained on close. Ephemeral resumption handles
  are omitted, with their presence recorded. Raw SDK diagnostics are withheld to
  prevent credential-bearing URLs from entering logs.
- Close terminates and joins the worker even during SDK setup. No reconnection,
  context reconstruction or uncertain inference replay exists. GoAway, tool
  cancellation, interruption and background inference end this narrow use.
  Those features are not silently mapped to successful turn completion.

## Accounting and real evidence

Existing Usage owns all receipts. Text/audio input and output use distinct
catalog rates; earlier generated audio can appear in provider context even with
text-only client input. Original usage metadata remains in Content and the final
semantic response. The adapter prices only one complete modality snapshot per
provider turn. Missing modality coverage, multiple snapshots, unsupported cache
or tool accounting stays unpriced. Under a configured threshold that stops later
dispatches; it is not a zero-cost response or an invoice estimate.

The isolated live witness on 2026-10-06 called the actual declared `lookup` once,
returned “The current color is violet.” and retained 43,201 PCM samples. Its
provider counters did **not** reconcile: prompt total 1,275 versus listed text
785 + audio 388, and response total 55 versus listed audio 51. Thoughts were
reported separately as 87. The adapter did not guess the missing quantities.
The original trial retained one unpriced turn and `stopped: true` under its
threshold. This qualifies explicit tools, retained speech, joined close and
conservative accounting; complete live price estimation remains unqualified.

`tests/gemini-live.test.ts` uses the actual SDK against a controlled WebSocket
peer. It checks native frontmatter/Control execution, one charge across tool
continuation, exact PCM retention, omitted checkpoint handles, incomplete usage,
cancellation during setup/response, loss, invalid format and event pressure.
`evals/scenarios/gemini-live.ts` performs the bounded live provider witness with a
separate machine/history and independent grading of retained bytes. It does not
grade speech intelligibility, audio input, playback, TURN/WAN, Windows or call UX.

## Explicit audio attachments

The additional `<installation>-duplex` connection declares text/audio input and
retained audio output. All profiles live in `models.yaml`; moving the original
declaration to YAML preserves its exact descriptor. The original connection
remains the preference. Select audio input explicitly; a model name alone does
not request a microphone or playback.

An admitted semantic command
`{type:"respond",audio:{call:"<owned transport call>",milliseconds:500}}` leases
one live task audio use for this turn. The sender, model call and transport call
must belong to the same exact invocation; sibling agents and service IDs confer
no authority. Capture accepts 10–5,000 ms of contiguous mono 48 kHz PCM16 in
10 ms frames, with a duration-plus-two-second acquisition deadline. A gap or
incompatible format returns the original partial packets without dispatching
model input or creating a Usage receipt. Authorization is checked again after
capture. This finite window can include transport-buffered decoded playout;
it does not establish original microphone coverage or speech boundaries.

After Usage admission the SDK sends manual `activityStart`, the bounded PCM
window and `activityEnd`. Automatic VAD stays disabled. The SDK send queue is
bounded by that one window (480,000 PCM bytes), not an ongoing producer. Input
packets, formats, positions and original bytes accompany the response's retained
artifact as `input`. The output transcript is distinct from input transcription.

After final model accounting, retained 24 kHz output is converted to 48 kHz by
linear interpolation and admitted to the original transport at 10 ms intervals.
Intermediate speech preceding blocking tools is delivered while that one billed
turn remains pending. Delivery is bounded per batch; full/stale/closed output
stops the use without retry. `session.response.media` reports local acceptance,
padding and generation, never remote playback or human hearing. A playback
failure preserves an already settled final model receipt. Close cuts the output
generation and releases the exclusive lease; it does not reopen either side.
The semantic close command is processed at response/tool boundaries; ordinary
Control cancellation interrupts the invocation while work is in flight.

This is bounded capture followed by inference and buffered playback, not
continuous low-latency speech, VAD, interruption or a shipped call agent. Existing
native voice prompts still return retained speech; the isolated
`audio-attachment` evaluation composes the lower-level admitted Ports in code.

## Incremental audio

Revision 3 adds `<installation>-stream`; `audio` and `duplex` retain their exact
descriptors and the default preference stays `audio`. The same explicit audio
command admits a 10–5,000 ms activity. `input_audio.delivery: stream` requires
`output_audio.delivery: stream` and a declared `max_buffer_samples`, currently
120,000 mono 24 kHz samples (five seconds). Original media is still retained;
delivery mode does not replace Content recording or grant another source.

Usage records the turn before acquiring/sending its first frame. Frames reach
the SDK as acquired, with one outstanding worker submission and a two-second
acknowledgment bound. This acknowledgment proves SDK submission, not network
delivery. The finite activity still caps total input at 480,000 PCM bytes; the
SDK offers no public drain receipt. A gap, cancellation or loss after dispatch
retains partial input, including an offending unsent frame, and leaves unfinished
charge unknown. The terminal Tool result links the provider's partial Content
artifact and joined cleanup. No uncertain input or inference is replayed.

Incoming PCM enters the attachment's bounded ring without waiting for playback.
A separate pacing loop converts 24 to 48 kHz with interpolation across chunk
boundaries; only the final tail is padded. Blocking function yields do not wait
for queued speech. On final completion Usage settles before waiting for output
drain. Queue overflow/refusal stops the use: already delivered provider events
are processed before the failure closes an unfinished context, preserving a
completion observed in the same event. Media observations distinguish pending,
locally accepted and failed output; remote playback remains unobserved.

Ordinary Control cancellation interrupts acquisition, playback and SDK work.
The semantic close command still acts at response/tool boundaries. Text-only
commands on this connection have no attachment and retain speech without local
playback. Automatic VAD, open-ended listening, barge-in with provider-context
repair, prompt-mediated media handoff and a calling UI remain separate work.

`audio-attachment` evaluation version 2 checks actual Chromium/libwebrtc and
the official SDK against a controlled peer. Input must span acquisition time,
Usage must already be pending, and independently decoded output must exist
before the peer emits completion. Input `profile: duplex` deliberately selects
the buffered predecessor as a negative control: it must fail the streaming
criteria. Tests also exercise input gaps/loss/cancellation, output pressure,
preserved completed charges and conversion across arbitrary chunk boundaries.
These checks do not qualify real Gemini audio recognition, physical audio,
WAN/TURN, production usage-counter completeness or Windows packaging.

## Continuous audio and composed prompts

Revision 4 adds `<installation>-live`, preserving all three earlier profiles and
the `audio` preference. It declares `voice_activity` triggering and `session`
metering, up to 120 seconds of input, 16 completed turns and 180 seconds of total
lifetime. Existing event, memory, submission and output-ring limits still apply.
This use may end earlier under pressure, a spending threshold or provider loss.

One explicit listen command opens the attachment after Usage admission. Gemini
owns automatic activity detection and reports interruption. AudioAttachment cuts
queued output, fences older producers and continues input. Each turn has its own
output boundary. Provider tool cancellations are semantic observations; Native
maps them to its own children through Control. It never undoes external effects,
reopens transport or reconstructs provider context. Cancelled tool results stay
local. Close interrupts input and joins the original SDK worker.

The same Usage receipt retains individually identified response measurements at
its original tariff. The final unreported continuous-input tail remains unknown;
missing modality evidence also remains unknown. A configured threshold stops
subsequent dispatch. None of this claims complete provider invoice reconciliation.

Use the [audio session library](../../bundles/audio-session/README.md). Model,
voice/settings and tools remain prompt frontmatter; source lending is original
invocation input. Automatic detection is provider-specific, while accounting,
authority, call cancellation and retained evidence use existing machine owners.
The OpenAI text profile does not silently acquire Gemini's VAD semantics.

The version 3 `audio-attachment` witness adds the published call and dictation
compositions over actual Chromium/libwebrtc. Controlled interruption must preserve
input, cancel an owned Tool and produce independently decoded 660/880 Hz output.
Real-provider input is a separate `gemini-audio` scenario. Physical sound,
WAN/TURN, Windows packaging and remote heard positions remain separate gates.

## Thirty-minute conversation profile

Revision 5 adds `<installation>-conversation` and preserves all four previous
descriptors and their preference. The new optional
[Voice Call composition](../../bundles/gemini-call/README.md) explicitly selects
it. No default machine selection or saved grant is changed.

The profile admits at most 30 minutes of 48 kHz input, 256 responses and 31
minutes of model lifetime. The ordinary frontmatter still owns prompt, voice,
settings and callable tools. One resource use, Usage receipt and audio lease
remain across at most four planned provider GoAway transitions. Context window
compression is requested at 65,536 tokens with a 32,768-token sliding target.
The provider owns that compression; it is not local History rewriting.

Continuation requires a current resumable checkpoint, idle inference, no pending
functions, remaining allowance and reauthorization of the exact model. Handles
stay in RAM and never enter retained content. Output is cut and new input is
retained but omitted while the replacement is opening. The Developer API does
not support a consumed-client-message pointer, so checkpoint input coverage is
explicitly unconfirmed. No audio, tool effect or uncertain inference is replayed.
Unexpected connection loss ends the original call. Each setup is bounded to 15
seconds inside the observed GoAway deadline, capped at 30 seconds.

Original input is retained asynchronously in one-second Content segments, with
at most eight queued/in-flight segments plus the current segment. Capture does not
wait for storage; backlog or the ten-second retention deadline, including queue
wait, stops the use
without replay. Semantic results join that already bounded queue before their
own two-second Content admissions; a response does not shorten an input segment's
retention allowance. Results link those segments without re-exporting the whole input. The attachment drops
its duplicate frame array only after the retention consumer accepts each frame;
offending and unaccepted tails remain observable. A 30-minute recording still
requires substantial durable storage. Provider delivery permits 65,536 events
and 256 MiB total, with the unchanged 32-event/1-MiB outstanding bound. SDK send
acknowledgments do not establish network drain or provider consumption.

This profile opts into Usage's conservative admission estimate. At the pinned
rates, one context/output-capacity reserve is USD 0.417792. Known attributable
cost remains in `usd`; uncertain modality amounts and final/transition tails
remain separate `provisional_usd`, with the original cost still unknown. A
successful provision permits later calls within the configured estimate.
Malformed or out-of-capacity counters, unexpected loss and pending work after
restart remain uncovered and block budgeted dispatch. No value is substituted
for a provider invoice, and no hard spending cap is claimed. See
[Model Catalog](../../docs/MODEL_CATALOG.md#conservative-session-budget-admission).

`gemini-conversation` evaluates the actual published composition, Chromium/native
WebRTC and controlled SDK checkpoints. `gemini-conversation-live` uses only the
selected Gemini credential and the retained documented audio sample. Both accept
an explicit duration; short runs do not qualify the 30-minute bound. Physical
microphone/speaker quality and external TURN/WAN need their own witnesses.

## Research and legacy reference

Read-only legacy inspection covered `berry/adapters/models/gemini/live-session.ts`,
`live-context.ts`, `live-input.ts`, `live-transport.ts`, `live-connection.ts` and
`live-worker.ts`. The useful boundaries are one cancellable SDK owner, correlated
function IDs, PCM format checks, raw usage observations and bounded ingress.
Legacy automatic turn/recovery policy and resumption from compiled conversation
are not copied into machine mechanisms. The separately selected conversation
profile above uses only observed provider checkpoints and never treats them as
evidence that uncertain work may be repeated.

Primary sources checked on 2026-10-06:

- [Live capabilities](https://ai.google.dev/gemini-api/docs/live-api/capabilities):
  audio output, transcription, protocol limitations and model differences.
- [Live tools](https://ai.google.dev/gemini-api/docs/live-api/tools): blocking and
  nonblocking function semantics; provider defaults do not define local policy.
- [Live API reference](https://ai.google.dev/api/live): setup, tool IDs, usage,
  interruption and resumption observations.
- [Live session management](https://ai.google.dev/gemini-api/docs/live-api/session-management):
  connection lifetime, GoAway, session resumption and context compression.
- [Gemini 3.8 Live](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-live)
  and [pricing](https://ai.google.dev/gemini-api/docs/pricing): selected model and
  observed modality tariffs. The supplied key's read-only model inventory also
  advertised this model; no `latest` alias selects an accepted implementation.

Cross-layer laws and the remaining media/call gates belong to
[Model Catalog](../../docs/MODEL_CATALOG.md#bounded-session-interaction-2026-10-06)
and [Capability composition](../../docs/CAPABILITY_COMPOSITION.md#28-live-models-and-composed-routines).


Revision 6 increases only the `conversation` output ring to its existing complete
response allowance: 1,048,576 mono PCM16 samples (2 MiB, about 43.7 seconds at
24 kHz). Provider speech can arrive faster than playback; the former five-second
ring rejected an ordinary response during physical acceptance. This changes the
conversation descriptor and Target. The four predecessor descriptors remain
exact, including their five-second streaming rings. The larger bound does not
delay playback until the response is complete, alter tariffs or weaken overflow,
interruption, lifetime and session byte limits. No dropped or uncertain speech
is replayed, and physical hearing remains distinct from queue admission.
