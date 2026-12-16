# OpenRouter models

OpenRouter is an adapter under the
[project role boundary](../../../runtime/README.md#runtime-host-adapters-and-packages).
This directory owns vendor requests, responses and streams through the official
OpenAI SDK; [the adapter factory](./provider.ts) supplies
selected credentials and configuration. Shared model operation contracts remain
in the runtime. Neither the adapter nor its SDK dependency is a Berry routine package.

The installed provider supplies model resources to the existing ModelCatalog.
`models.yaml` owns IDs, capabilities, schemas, defaults and dated accounting
declarations. The credential remains `model:<installation>`. This provider uses
the selected OpenRouter key; without it, the connection is unavailable.
Agents select a provider model ID. When several catalog entries describe that
model, catalog preference determines its settings and response mode.

## Finite transcription

`openrouter-transcribe` accepts up to 15 seconds of 16 kHz PCM16 audio and sends
it to the selected Google endpoint through OpenRouter. The adapter requests a
structured text result. Silence produces an empty transcript. The catalog
declares the supported routes and token prices. [Model catalog](models.yaml)
