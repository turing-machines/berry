# OpenRouter models

The installed provider supplies model resources to the existing ModelCatalog.
`models.yaml` owns IDs, capabilities, schemas, defaults and dated accounting
declarations. The credential remains `model:<installation>`. Without a selected
key, each model the signed-in Berry account opens keeps its connection and runs
through Cloud on account credits, with the same dialect
([account models](../../composition/CLOUD_ACCOUNT.md#models-and-shared-funding)). Catalog additions
do not grant an existing agent new connections or select a different model for
it. Existing text descriptors and preference order remain unchanged. Claude
Opus 5.5 already has request and stream connections.

## Finite media

Large acknowledged image responses are retained as Content files before asset
admission; scoped State holds their references and bounded completion receipts.
Recovery reads that exact retained response without another provider request.
The initial live Sunburst attempt exposed a response larger than State's 1 MiB
record allowance. It remains an original unknown outcome; the later correction
does not reconstruct its lost response or repeat its generation. HTTP failures
retain their numeric status without exposing provider error bodies or credentials.
The 2026-10-09 corrected Flare/Sunburst image-routing witness retained two real
images, reference bytes and complete reported image cost. See the Video Studio
README. Google AI Studio refused
Nano Banana with quota HTTP 429; catalog presence is not current provider access.

The 2026-10-09 addition supplies these provider-local connections:

| Connection | OpenRouter model ID |
| --- | --- |
| `gpt-image-2.5-sunburst` | `openai/gpt-image-2.5-sunburst` |
| `gpt-image-2.5-flare` | `openai/gpt-image-2.5-flare` |
| `nano-banana-2.1` | `google/gemini-nano-banana-2.1` |
| `gpt-image-2` | `openai/gpt-image-2` |
| `nano-banana-pro` | `google/gemini-3-pro-image` |
| `nano-banana-2` | `google/gemini-3.1-flash-image` |
| `flux-2-pro` | `black-forest-labs/flux.2-pro` |
| `seedance-2.5` | `bytedance/seedance-2.5` |

An installation named `openrouter` prefixes these with `openrouter-`. Programs
call a granted connection as an ordinary Tool. Text routines still select text
models. Example input for Sunburst:

```json
{"prompt":"A cinematic wide shot of an abandoned observatory at dawn", "settings":{"quality":"max","aspect_ratio":"16:9"}}
```

`reference` or `references` accepts admitted Content file references, not URLs
or local paths. At most four PNG/JPEG/WebP images, each at most 4 MiB, are sent
as their actual pixels. Seedance alternatively accepts `first_frame` and optional
`last_frame`, without mixing frame and reference modes. Its profile permits
4–30 second integer durations, 480p/720p and declared aspect ratios. These are
clip limits, not a total film duration. Its default is five seconds at 720p with
audio. Image profiles produce one image per call; Sunburst/Flare default to
`high`, with `max` explicitly selectable. Google profiles default to 2K.

The official OpenAI SDK's public request transport implements OpenRouter's
dedicated `/images` and `/videos` JSON APIs. Its Sora/image convenience methods
have different schemas. SDK retries are disabled. Control owns bounded recovery;
the provider retains original jobs in its existing scoped State. Content retains
bytes; results contain file references and provider observations. Image response
buffering is bounded to 48 MiB; a video of any size is retained, reordered whole to
play while it downloads. SDK-only hidden
response metadata is excluded from machine JSON.

After an acknowledged video submission, failed polls/downloads request recovery
of that same job. Each observation use permits 60 polls spaced 30 seconds apart,
within the caller's original deadline. Losing the submission acknowledgement
does not authorize another POST. An acknowledged image response is retained
before file admission, allowing original bytes to be recovered after a storage
interruption. Cancellation stops local work, not remote billing.

Usage records numeric `usage.cost` in USD with `basis: provider_reported`.
The `reported_usd` rate of one is a currency identity, **not $1 per image/video**.
Missing/malformed cost stays unknown. No conservative media price reservation
or hard spending cap is claimed. Failed intermediate observations leave the
original receipt pending so terminal recovery can settle it once.

Sources: [image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation),
[video API](https://openrouter.ai/docs/guides/overview/multimodal/video-generation),
[image inventory](https://openrouter.ai/api/v1/images/models),
[video inventory](https://openrouter.ai/api/v1/videos/models).

The controlled integration test exercises the SDK, installed provider, catalog
grants, Control, State, Content and Usage, including host reopen and lost
acknowledgements. It does not establish real-provider quality/availability,
sung lip sync, audio/video reference input, streaming images, upscaling or
Midjourney parity. Midjourney and Suno are not supplied by these additions.

## Image quality evidence, 2026-10-09

Artificial Analysis AA-Image-T2I v2.0 ranks Sunburst **max** first (1198±9),
Flare **max** second (1191±9) and Nano Banana 2.1 fourth (1160±10).
Sunburst and Flare's 95% intervals overlap. Midjourney v8.2 is absent.
These settings do not certify Berry's default `high` profile.
[Source](https://artificialanalysis.ai/image/leaderboard/text-to-image).

Arena's photorealistic/cinematic category places Sunburst first (1430±10),
Flare second (1414±10) and Nano Banana 2.1 fourth (1339±14); these entries
are preliminary. It supplies no direct Midjourney v8.2 comparison.
[Source](https://arena.ai/leaderboard/text-to-image/photorealistic).

One direct review includes Midjourney v8.2 and published prompt/results data,
but only three practical first-output rounds. It favours Midjourney's
photographic style and notes weaknesses in secondary text. This is useful
visual evidence, not broad blinded proof of universal equivalence.
[Source](https://theseguysknow.io/best-ai-image-generators/).

Sunburst and Flare at `max` are the best-supported candidates for a matched
Video Studio trial; Nano Banana 2.1 is another candidate. Use equal candidate
counts, the same references and blind human scoring of art direction, character
continuity, prompt adherence and animation suitability. Retain rejected takes
and exact settings. No evidence inspected here establishes “100% no worse than
Midjourney v8.2”, especially against a creator's personalised, curated workflow.
