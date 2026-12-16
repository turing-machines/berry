# Gemini Media

From the Berry repository root, run `berry deploy packages/gemini-media --json`. Its deployed name is `berry.gemini-media`. The operator grants Gemini access through the standard model credential selection. A routine needs the package operation and `content_retain` in its granted closure.

The `generate` entry takes a `model` and `prompt`. The selected profiles are listed in [Gemini model catalog](../gemini/models.yaml). Images and videos also accept a retained PNG or JPEG in `reference`. Video accepts `seconds` from 3 to 15. The result includes the original operation ID, the generated file and a JSON receipt with inline media replaced by file references.

The adapter uses the official Google SDK. The original call records its scoped submission before dispatch. For video, it records the accepted interaction ID before polling. The package can resume collection in the same session. Its `collect` entry accepts `{operationId}` and reads that original video with the same credential selection. A missing acknowledgement leaves the original submission uncertain.

The package uses the [runtime and host boundaries](../../../runtime/README.md#runtime-host-adapters-and-packages). Provider protocols are documented by Google for [image generation](https://ai.google.dev/gemini-api/docs/image-generation), [video](https://ai.google.dev/gemini-api/docs/omni) and [music](https://ai.google.dev/gemini-api/docs/music-generation).
