# Video Studio

A native agent using resources already supplied by its machine. Platform owners
remain Control, State/History, Content, Secrets, Usage, Installations and Services.
The agent owns the brief, timeline, creative choices, progress and revisions.

| Requirement in the agent | Example installed binding | Implementation owner |
| --- | --- | --- |
| `image.sunburst`, `image.flare` | OpenRouter Sunburst and Flare model resources | Optional OpenRouter component, existing ModelCatalog |
| `video.clip`, `video.music`, `video.collect` | `gemini-media.clip`, `.music`, `.collect` | Optional Gemini Media component |
| Explicit `videoProvider` for Higgsfield clips | Captured `<component>.mcp`, `web.upload`, `web.download` | Higgsfield and Web components; authored shot policy in this bundle |
| `video.probe`, `video.sample`, `video.render` | `ffmpeg.probe`, `.sample`, `.render` | Optional FFmpeg component using Computer |
| Instance State, Content readers | Existing same-named Tools | Existing machine mechanisms |
| Declared review interface | Packaged HTML and `open_review` action | Existing UIHost, Surfaces and Content |
| Planning, conversation and visual review models | Prepared model connections | Existing ModelCatalog |

The existing preparation `connections` map selects these implementations. These
are authored dependency names, not global aliases or a second registry. Other
agents can bind their own names to the same installed Tools; compatible alternate
Tools can be selected without rewriting Video Studio. Changes create an explicit
new preparation and never redirect an accepted Target.

## Higgsfield video selection

For an explicitly selected Higgsfield video model, the worker validates the live
model contract, all planned shot durations and captured Tool permissions before
any paid media dispatch. It retains that model contract in the original project.
The authored `higgsfield.mjs` module transfers retained starting images through
Web, confirms the provider media, quotes each exact video request, reserves the
selected project credit allowance and saves the original job ID before polling.
Provider-specific payloads stay here; generic MCP has no Higgsfield branch.

Collection advances through ordinary Native checkpoints in the asynchronous
worker. Status failures can continue from the original job; unknown submissions
and unknown uploads never authorize duplicate effects. After a lost upload reply,
the agent can download the original registered provider object through Web and
compare its complete byte count and SHA-256 with the retained reference. Only an
exact match allows confirmation of the original media ID; it neither repeats the
PUT nor invents a receipt for it. An unavailable or different object stays unresolved.
A completed download is
retained as Content and follows the existing FFmpeg montage/review path. A scene
revision keeps the same provider/model, all other scenes and the soundtrack.
Higgsfield credits are separate from USD accounting. The allowance is a conservative
quote reservation, not an invoice or a guaranteed hard cap on provider billing.
Music remains a separate prepared resource or an explicitly supplied retained file.

The controlled Native integration in `tests/video-studio-higgsfield.test.ts`
checks text/image paths, model preflight, missing grants, exact timeline trimming,
one-shot revision, status recovery, unknown dispatch and credit refusal. These
checks do not establish real-provider completion or final film quality.

## Image selection

For each new reference, frame or corrected frame, `prepare_image` passes the
original prompt, user brief, role and reference count to `choose_image`. The
classifier chooses one of four profiles from [image-profiles.mjs](image-profiles.mjs):
Sunburst/Flare final (`quality: max`) or draft (`quality: high`). These film presets produce
one 16:9 image. They are agent policy, not an additional model inventory.

`catalog: true` supplies the actual captured Tool definitions and parameter
schemas to selection. The provider catalog remains the schema/default/tariff
owner. `choose_image` contains dated model-selection criteria and source links;
it distinguishes provider positioning, benchmark evidence and inferred policy.
Default is final quality; explicit preview/economy requirements affect selection.
These are initial presets, not proof of superior film quality or reference fidelity.

The project records the chosen request before `generate_image` dispatches it.
The classifier cannot rewrite the prompt or references. `generate_image` derives
parameters from that exact profile, invokes the selected granted resource and
returns its retained assets plus `imageSelection`. Original provider output and
classifier evidence remain in ordinary History; project generations retain the
selection beside the asset. Selection failure precedes the image intent, so it
does not mark an unstarted media request as pending. Execution failure never
selects another model or implements a new resource retry loop.

Source descriptions checked 2026-10-09:
[Sunburst](https://openrouter.ai/openai/gpt-image-2.5-sunburst) is positioned for
precision, [Flare](https://openrouter.ai/openai/gpt-image-2.5-flare) for throughput,
and [Nano Banana 2.1](https://openrouter.ai/google/gemini-nano-banana-2.1) for
Flash-tier generation/editing, including product/material/background work.
[AA-Image-T2I v2.0](https://artificialanalysis.ai/image/leaderboard/text-to-image)
places Sunburst/Flare max in rank range 1–2 and Nano in 4–6. The first two intervals
overlap. This board measures text-to-image preference, not this agent's routing,
reference continuity or Midjourney 8.2 parity. Draft presets are not certified by
the max-profile scores. Nano Banana remains in the machine catalog but is excluded from this initial
automatic selection after its live Google AI Studio route returned HTTP 429 quota
exceeded on 2026-10-09. A mandatory unsupported model chooses `unavailable` and
refuses before media dispatch. Actual prices/accounting come from the machine; benchmark
list prices do not authorize spending or provide a per-request quote.

The public entry is `studio`, an ordinary Berry conversation using the shared
Conversation UI. Briefs, duration, planning, progress and requested corrections
belong in that conversation. The declared instance interface opens immediately,
including an empty project. Its `open_review` action reads the same instance State:
video/audio playback, reference images, source scenes, retained
edit versions and a download link. Partial projects remain reviewable before a
film exists; incomplete charges are displayed separately from retained assets. It serves only explicitly selected Content files, including range
requests for seeking. It has no generation controls, second chat or project form.
The existing UIHost serves only file references returned by the successful,
explicitly file-delegated action. A view reads the latest project on opening;
Refresh reads changes while it is open. UI drafts retain the selected asset,
paused position and review expansion. Restoration never resumes playback.
Both opening and restoring the viewer perform no model or media
generation. `revise_shot` replaces one explicitly requested scene and retains the
other sources, soundtrack and earlier edits in the same instance.

`video_studio` accepts a `brief` and creates an original visual music film of the
requested length. Optional `durationSeconds` fixes the exact selected timeline;
otherwise the planner follows the brief. The number and durations of shots follow
that timeline. The composition retains the plan, song, character reference, source shots, edits
and reviews in its instance State and ordinary Content. A supplied `plan` and
retained `music` and `reference` operands and a source-ordered `shots` prefix allow explicit reuse.
`reference` is a character image only. Style videos and images belong in the
`references` array (at most four retained file operands). The background planner
samples each through FFmpeg, reads the bounded contact sheet and sends actual
JPEG bytes to its vision model before any music/image/clip generation. It retains
source references, timestamps and visible-style observations in the plan. An
unobserved supplied plan is treated as creative direction when references are
also supplied. Decoder failure stops before media generation; filenames never
stand in for viewed frames. Sparse samples do not assess audio or continuous motion.
`resume: true` continues the current saved project without regenerating its music,
reference, frames or selected shots. A new-film call refuses to overwrite a saved
project. Each generation intent is saved before dispatch and its returned asset
and original receipt are saved before the next stage; an unresolved intent blocks
resubmission. Rendered edits are saved before visual review, and the single
automatic revision allowance survives failures and continuation. `visualMode` selects
`image_to_video` (default) or `text_to_video`; the latter has no shared image
reference and offers weaker visual continuity. It is an explicit choice, never
an automatic fallback following a provider refusal.

The selected Veo Tool generates 4-, 6- or 8-second clips. Each planned shot selects
1–8 seconds of its source; a longer film uses more shots. The composition locks
and probes the soundtrack before generating visuals. It requires a full-length
track unless `musicMode: loop` is explicitly selected. Looping is an editing
choice and makes no claim of a seamless musical transition. A prompt cannot
guarantee a music provider's returned duration.

The renderer creates a 720p/24fps MP4 with authored captions and a contact sheet
of up to twelve frames, with exact sample times and shot indices. A separately
instructed vision routine reviews that visible evidence. Long films have sparse
coverage; an unshown shot is unassessed. At most
one requested shot is replaced; other shots and the soundtrack are reused. Both
edits remain retained. `render_revision` exports an explicit edit operation with
no generation grants. Contact-sheet review cannot establish motion, acoustics,
beat alignment, lip sync or author-level artistic quality.

`restore_project` copies an explicitly supplied original project into an empty
conversation through existing instance State. Call it with no arguments after a
message containing a JSON document with `operation: restore_project`, `project`
and `source`. The routine reads that exact message through the frozen
`machine.context.read` reader, so the model never transcribes large plans or hashes. It validates retained file roles
and exact recovery operands, and refuses overwrite. Retained jobs, original
uploads, unsubmitted prepared requests and unresolved image intents can be
restored without starting them or clearing uncertainty. A retained upload
observation is checked against the actual original and downloaded file metadata.
Restoration itself performs no inference or media generation. Code preserves the
exact plan, operands, receipts and source provenance. This is solution-level project transfer, not mutation of
an old accepted conversation or reconciliation of its Usage.

## Installation and preparation

`example/video-studio@1` remains in the standard agent catalog. Catalog capture
works before its requirements are configured; listing never starts generation.
Reset retains configured component selections, exact package content and credential
references through existing machine setup restoration. Behavioral installations
survive through the same machine configuration as every other agent. Project data
and conversations follow Reset's separate erasure contract.

Select the ordinary optional components:

- `berry/openrouter@2`: the two image resources and a classification model
  (the example preparation grants `openrouter-jev`), besides conversation/planning.
- `berry/gemini-media@1`: explicit custody reference authorized for
  `model:<installation-id>`. No Computer, FFmpeg or workspace requirement.
- `berry/ffmpeg@1`: explicit Computer dependency and FFmpeg/FFprobe executable
  paths. No cloud credential or viewer requirement.
The earlier `example/video-review@1` service package remains available for exact
predecessor installations. New preparations need no viewer component or service.

For installations named `gemini-media` and `ffmpeg`, pass this
ordinary map when reviewing/preparing the agent:

```json
{
  "image.sunburst": "openrouter-gpt-image-2.5-sunburst",
  "image.flare": "openrouter-gpt-image-2.5-flare",
  "video.clip": "gemini-media.clip",
  "video.music": "gemini-media.music",
  "video.collect": "gemini-media.collect",
  "video.probe": "ffmpeg.probe",
  "video.render": "ffmpeg.render",
  "video.sample": "ffmpeg.sample"
}
```

Permissions name the real selected bindings, plus the required State, Content,
and model operations. The manifest grants no credential or money.
The shared bundle installer already supports these explicit connections.
Installing a component neither grants use nor starts a paid operation.

The viewer remains packaged solution HTML using ordinary UIHost and Site. It consumes
Berry's existing read-only appearance context and follows the selected theme.
The shared Conversation UI remains the only chat. Saved media can be reviewed
without installing or authorizing generation and processing.

The former combined package is no longer built or offered by current source.
Existing machines retain its exact acquired bytes and original accepted work.
No same-name fallback, History rewrite, guessed secret or automatic migration
connects those preparations to the new implementations. The frozen predecessor
fixture verifies actual retained code; it is not runtime compatibility glue.

## Execution and verification

`video_studio`, planning-only work and scene revision use Native asynchronous child calls; normal
conversation remains responsive. Production advances through `next` checkpoints.
The agent's pending creative intent and the component's original external job are
different facts in existing scoped State, not competing job registries. Collection
uses the known original job. Missing POST acknowledgement never authorizes replay.

[Gemini Media](../../components/gemini-media/README.md) owns SDK transport,
operation recovery, dated model declarations and original billing evidence.
[FFmpeg](../../components/ffmpeg/README.md) owns the processing profile and actual
locality/format/size limits. Neither adds a new foundational Resource subtype or
puts video-specific policy in `machine/`.

The synthetic render witness uses explicit duration and executable paths; the
`live` script mode additionally requires explicit Gemini/OpenRouter credentials
and uses the existing USD 20 trial allowance. `collect` needs only Gemini and an
explicit retained job. The scripts use disposable machines. `video-studio-inspect`
observes a stopped trial without starting or resuming work.

Tests cover variable duration, asynchronous conversation, restart, explicit
project restoration, original-operation collection, predecessor code, independent
component activation and reuse by unrelated agents. Controlled transport and
native rendering do not establish new real-provider quality. The declared-view
follow-up passed the generic Chromium journey and three isolated Windows trials:
packaged Reset with an immediately available empty interface, retained MP4
playback/position restoration, and partial MP3/JPEG review. The playback trials
use the controlled WSL backend; the Reset trial uses the packaged backend.
Evidence and the delivery receipt are in `artifacts/instance-interface/`.
The qualified artifact was delivered to `C:\Berry`; all three installed agents,
existing instances, credential references and the saved permission ceiling were
verified. The existing exact Harness 1→6 migration was recorded separately.
No user-machine reset or paid generation occurred. The full root check reported
1,746 passes, three process-level SIGSEGV failures and seven skips; the three
failed files passed separately (49 tests). This is not a green full check.
Historical production/UI evidence and original failures remain in
[the dated research record](../../docs/VIDEO_AGENT_RESEARCH_2026_10_09.md).

The image-selection follow-up uses `tests/video-studio-images.test.ts` to check
all four profiles, exact prompts/reference bytes, refused selections, permission
boundaries and inert reopen through the actual provider adapters with controlled
transport. `evals/scenarios/video-studio-images.ts` version 3 passed four real
classification cases and two real Flare/Sunburst image operations, including
reference conditioning. Trial `/tmp/berry-eval-uZKyVj/trials/001` retains the
original History and cost; exported evidence lives in
`artifacts/video-studio-image-routing/`. Its accounted total was USD 0.270427446.
Earlier Nano quota failures and the original oversized-State failure remain
separate unknown outcomes. This does not certify routing across every brief,
artistic superiority or a complete new film.

The frozen Windows candidate passed the complete check (1,843 tests, nine skips,
both typechecks and the 493-file architecture check). Its packaged Reset journey
also passed with the exact new bundle, editable Conversation UI, empty graphical
view and no inference. Original evaluator-setup failures and intermittent native
failures remain in the qualification record; a passing run does not establish
their root-cause repair. The delivery receipt is separate from these evaluations.
Artifact `b892d009d3fe0062b56aa23f9c7fa06a63b6f5b3b941b48f897a43779e562d02`
was delivered to `C:\Berry`, and the new Video Studio preparation was selected.
All three public agents, four exact retained preparations and existing instances
remain available. Only the two image resource grants were added; current delegated
descriptors consequently change while accepted older Targets remain exact.
Original video/music/processing connections, secret references and Usage were
preserved. New conversations use the new chain; earlier conversations keep their
accepted code. See `artifacts/video-studio-image-routing/qualification.json` and
`agent-verified.json`. Delivery performed no reset or media inference.
