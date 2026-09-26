# Native media input

Status: implemented for initial structured input and later native port messages.
Date: 2026-09-25.

The machine records content without interpreting it. Native routines compile it
for their selected model; adapters own provider spelling and reject unsupported
formats. The model interprets the media. There is no automatic transcription,
frame extraction, description, model substitution or media-to-text fallback.

## Content

A2A calls a content item a `Part`, with `text`, `raw`, `url`, and `mediaType`.
Its specification says: "A `Part` MUST contain exactly one of the following:
`text`, `raw`, `url`, `data`".
[A2A specification](https://a2a-protocol.org/latest/specification/), checked
2026-09-25. Berry uses the text and file subset of that vocabulary, not the
complete A2A protocol. Arbitrary structured arguments keep their existing JSON
contract; another structured-data part is unnecessary here.

Successful Tool results can use this same content-parts convention. Generation
adapters preserve the original call ID and compile returned images as image
blocks, including browser screenshots. They do not stringify image bytes into
prose. Text-only compaction retains exchanges containing media in either user
messages or Tool results until a media-aware policy is supplied.

```json
{
  "parts": [
    { "text": "What happens in this recording?" },
    { "mediaType": "video/mp4", "raw": "BASE64_BYTES" }
  ]
}
```

`raw` contains canonical base64 bytes. Alternatively a media part can contain an
HTTPS `url`, without embedded credentials. `filename` is optional. Text parts
contain only `text`; media parts require `mediaType` and exactly one of `raw` or
`url`. MIME spelling is lowercase without parameters. The MIME type is open, not
an enumeration of image/audio/video. The example
uses a placeholder; real input must contain valid base64. Empty/ambiguous parts,
extra fields, invalid MIME types and invalid base64 fail preparation. An empty
`raw` string is valid canonical base64 for a zero-byte file; a provider may still
reject an empty image or document.

[Packaged resources](BUNDLES.md#packaged-resources) return these same parts through
`read_resource`. Resource bytes enter model context only when a routine calls the
Tool and retains its result. Strict UTF-8 reads return a text part instead.

The sole-field `{parts: [...]}` envelope is reserved for model user content.
Ordinary JSON arguments outside that envelope retain JSON serialization. A
routine accepting initial media declares `input: {type: object}` or a more
specific schema. The default callable argument remains optional text; adding
media does not silently widen existing Tools' argument contracts. Later input
uses `Machine.send(id, {id, content: {parts: [...]}})` on an input-enabled port.
These messages remain separate from the initial argument and tool results.

Initial content, accepted messages and prepared provider requests are retained
in the existing one-file history. Inline bytes survive reopening exactly. A URL
records a reference, not a snapshot: the external content can change or expire.
The compiler does no network or file IO. Uploads, local-file reads and any future
large-object storage remain explicit effects outside this representation.

Port lifetime quotas count the encoded JSON, including base64 and record
overhead. Binary transport, continuous audiovisual timing, codecs, playback,
uploads and remote file-handle resumption are not implemented by this change.

## Model connections

Select capabilities through `model.select.input_modalities`, or name a provider
and model explicitly. The selected descriptor is pinned for the execution;
incompatible new input fails before inference rather than changing models.
Model modality eligibility and the adapter's supported MIME formats must both
hold. Unknown formats are retained by general ports but rejected by a model
compiler that does not implement them.

| Adapter | Implemented input mapping |
|---|---|
| OpenRouter | Image to `image_url`, inline audio to `input_audio`, video to `video_url`, PDF to `file`. |
| Anthropic | JPEG/PNG/GIF/WebP to `image`, PDF to `document`, with base64 or URL source. |

OpenRouter audio accepts inline WAV, MP3, AIFF, AAC, OGG, FLAC and M4A MIME
spellings implemented by the adapter. Its protocol does not accept audio URLs.
PDF requests explicitly select native model processing, without an OCR fallback.
Actual codec, duration, size and URL support also depends on the serving model.
[OpenRouter multimodal](https://openrouter.ai/docs/guides/overview/multimodal/overview),
[audio](https://openrouter.ai/docs/guides/overview/multimodal/audio),
[video](https://openrouter.ai/docs/guides/overview/multimodal/videos),
[PDF](https://openrouter.ai/docs/guides/overview/multimodal/pdfs),
[Anthropic vision](https://platform.claude.com/docs/en/build-with-claude/vision),
[PDF](https://platform.claude.com/docs/en/build-with-claude/pdf-support).

The YAML catalog declares image/file support for the existing generation
connections and adds OpenRouter Gemini 2.5 Flash Lite for audio/video input.
Capabilities and dated prices were checked against the
[public catalog](https://openrouter.ai/api/v1/models). This adapter still returns
text generation; media output and realtime sessions need their own concrete
integrations.

Messages retain their media parts through context compilation. Built-in text
compaction stops before a media-bearing exchange. Original input remains on
every primary request; the text summarizer receives a notice instead of its
binary bytes. A custom context policy may deliberately select a different
suffix, but automatic multimodal summarization is not claimed.

## Verification

The final `npm run check` passed 186 tests and checked inward dependencies across
48 source files with no cycles. Changed Markdown links and the protected legacy
boundary were checked separately.

[Media tests](../tests/media.test.ts) exercise native input through both SDKs,
queued input, same-ID retry and reopening, declared-modality selection,
unsupported-format rejection before dispatch, large base64 input, and text
compaction boundaries. Images/audio/video/PDF retain their provider-specific
content parts instead of becoming a JSON string.

`npm run test:assembly` is a bounded paid acceptance suite. It builds isolated
assemblies, retains SQLite and reports, and never retries failed tasks. The media
fixtures use local ffmpeg with one worker thread. This is test tooling, not a
runtime dependency. On 2026-09-25 all five tasks passed in one run:

- A streaming routine observed a failing arithmetic check, edited the source,
  and reran the check successfully. An independent process verified the result
  and unchanged test file; 23 routine output fragments were recorded.
- Haiku identified the tallest bar in an image and read an invoice total from PDF.
- Gemini counted two audio beeps and identified the color order in a short video.

Nine provider requests were made, all HTTP 200. Each completed execution reopened
with the same result and port cursor without another inference. Independent
SQLite checks found one terminal outcome and source/forwarded fragments in the
same commit. Artifacts: `/tmp/berry-assembly-live-9IRewQ/`.
These small fixtures establish tested integration behavior, not general model
accuracy, arbitrary codec support or media output support. Direct Anthropic media
encoding was checked through its SDK with controlled responses, not a paid run.
