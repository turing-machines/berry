# Gemini Media

An optional ordinary Component supplying finite, installation-relative Tools:
`<id>.image`, `<id>.clip`, `<id>.music`, `<id>.collect`. Any prepared agent or
library can select these through existing `connections`. Video Studio has no
ownership of the integration. No Computer, FFmpeg, workspace or viewer is needed.

Select `berry/gemini-media@1`, configure `secret`, and authorize that exact custody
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

Component-scoped State retains original Control call IDs and provider operation
names. Known video jobs permit bounded GET/download observation; an unacknowledged
submission is never repeated. Local cancellation stops observation, not necessarily
provider work. Collection of an explicitly supplied old job creates no generation
POST and does not settle the original ended charge. Usage remains authoritative
for reservations, original receipts and unknown cost.

The component's active-call set only joins cleanup; Control schedules work.
There is no media job manager, task registry or separate billing ledger.

## Verification boundary

`tests/video-provider.test.ts` exercises the actual pinned SDK against controlled
transport: image/music request bodies, one-attempt failures, original receipts,
video collection, restart and uncertain accounting. `tests/media-components.test.ts`
uses actual machine assembly, two independent native consumers, shared Usage and
unrelated component activation. These are not new paid-provider quality trials.
The prior solution's real-provider results belong to their retained implementation.
