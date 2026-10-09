# Gemini Media

An optional ordinary Component supplying finite, installation-relative Tools:
`<id>.image`, `<id>.clip`, `<id>.music`, `<id>.collect`. Any prepared agent or
library can select these through existing `connections`. Video Studio has no
ownership of the integration. No Computer, FFmpeg, workspace or viewer is needed.

Select `berry/gemini-media@2`, configure `secret`, and authorize that exact custody
reference for `model:<id>`. Installation, secret permission and Tool grants are
separate. The existing ModelCredential owner rechecks access before requests;
there is no credential lookup by vendor/name or implicit account substitution.
The package is advertised in the distribution, not enabled by default.

`models.yaml` owns the exact media profiles and dated tariffs. These operations
are metered custom Tools through existing Usage. They do not pretend to be text
generation descriptors or add a second ModelCatalog. Changing the implementation,
catalog, SDK package, installation or credential changes its exact binding.

The official `@google/genai` SDK owns request construction. The primary APIs are
[`generateContent` and `generateVideos`](https://googleapis.github.io/js-genai/release_docs/classes/models.Models.html),
[`getVideosOperation`](https://googleapis.github.io/js-genai/release_docs/classes/operations.Operations.html)
and [`interactions.create`](https://ai.google.dev/gemini-api/docs/music-generation).
SDK submission retries are disabled for both API implementations. A per-request
fetch boundary additionally refuses a second dispatch, redirects and other
origins, bounds JSON and sanitizes errors. Original response counters and IDs
are preserved before SDK normalization; media bytes become retained file operands.

The SDK's disk download API is not the Content streaming interface. Original
video bytes are therefore read through bounded fetch from the exact validated
Google file endpoint, with the current credential, directly into retained chunks.
This is byte transport, not a second implementation of generation endpoints.

Component-scoped State retains original Control operation IDs and provider operation
names. Known video jobs permit GET/download observation through Control's bounded
recovery attempts, without a component failure-retry timer; an unacknowledged
submission is never repeated. Local cancellation stops observation, not necessarily
provider work. Collection of an explicitly supplied old job creates no generation
POST and does not settle the original ended charge. Usage remains authoritative
for reservations, original receipts and unknown cost.

Revision 2 qualifies the one-video duration estimate as a charge ceiling. Unknown
actual charges retain that exposure and do not block affordable unrelated work.
Google's [Veo tariff](https://ai.google.dev/gemini-api/docs/pricing) charges successful
generation only: an original `done: true` error with no response measures zero
generated seconds. An original code-14 unavailable error qualifies a new Control
attempt; malformed/contradictory receipts, transport loss and failed downloads do
not prove zero cost or permit another submission. Each replacement has a distinct
operation/accounting identity. Explicit collection only re-observes its supplied
job. Revision 1 Targets are not aliased to this changed implementation; component
and consumer changes require ordinary review while original History stays exact.

An image response can report a complete total while omitting some output modality
attribution. The original receipt remains unchanged and actual cost stays unknown.
The integration may supply simultaneous upper bounds for text/thinking and image
tokens from that complete total; Usage retains their priced amount as provisional
exposure, allowing affordable subsequent work. No missing tokens are labeled as
text or images. Contradictory totals, unsupported modalities and tool-use charges
refuse this bound. This follows Google's [UsageMetadata definition](https://ai.google.dev/api/generate-content#UsageMetadata)
and [published model limits](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-image).
Image/music submission loss still has no qualified admission ceiling or safe
resubmission; the video profile's successful-only billing rule does not apply.

The component's active-call set only joins cleanup; Control schedules work.
There is no media job manager, task registry or separate billing ledger.

## Verification boundary

`tests/video-provider.test.ts` exercises the actual pinned SDK against controlled
transport: image/music request bodies, one-attempt failures, original receipts,
video collection, restart and uncertain accounting. `tests/media-components.test.ts`
uses actual machine assembly, two independent native consumers, shared Usage and
unrelated component activation. These are not new paid-provider quality trials.
The prior solution's real-provider results belong to their retained implementation.
