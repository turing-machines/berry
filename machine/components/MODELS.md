# Models

A model is one kind of component. This document fixes how models are described,
so that a routine can state what it needs and an assembly can bind a concrete
model that satisfies it.

We adopt no existing catalog wholesale:

- **OpenRouter's public list** is shaped around its router. Prices are the top
  host's, the context is an aggregate, and `created` is the listing date.
- **models.dev** has no class field and only boolean capabilities.
- **LiteLLM** identifies a model by a routing string.

We define a small format of our own and fill it through importers, which are
adapters:

- OpenRouter `/models` and `/endpoints`, for live data;
- models.dev, for broad open coverage;
- LiteLLM, for non-chat pricing and retirement dates.

The structure borrows from:

- OpenRouter's provider document (typed modalities, priced items with units);
- models.dev's split between a model and a provider's offering of it;
- Anthropic's `{supported}` capability shape;
- Apple's refusal at admission.

## Three objects

A descriptor is three objects kept in the history:

1. **Model** — what the model is, whoever serves it.
2. **Endpoint** — where and how it is served.
3. **Verification** — what was measured, and when.

### Model

```yaml
kind: Model
name: minimax-m3                     # our stable name
class: generator                     # first-class, required
vendor: minimax
snapshot: minimax/minimax-m3         # the pinned version; aliases are resolved when the catalog is built
modalities: { input: [text, image, video], output: [text] }
capabilities:                        # typed values, never plain yes/no
  tools: { choice: [auto, none, required], parallel: switchable }
  structured_output: { dialect: openai-strict }
  effort: { levels: [low, medium, high], default: medium, can_disable: true }
  caching: { mode: automatic, min_tokens: 1024 }
lifecycle: { released: 2026-08-01, retire_not_before: 2027-03-01 }
source: https://…
```

**Classes.** A model has exactly one class. The class decides the shape of the
answer:

| Class | Answer |
|---|---|
| `generator` | Text, calls, or media. The output modalities say which. Image and video generation are generators. |
| `classifier` | A typed decision with probabilities: a choice among options, a score, or a probability. |
| `reranker` | Relevance scores for documents against a query. |
| `embedder` | Vectors in a named space. |
| `transcriber` | Text from speech. |
| `speaker` | Speech from text. |
| `realtime` | Duplex conversation: it listens and speaks, and handles its own turn-taking. |
| `recognizer` | Structure from media: text, labels, boxes, masks. |

**Capabilities** are typed. A yes/no flag cannot say which subset of JSON Schema
a structured output accepts, which forms of tool choice work, or which effort
levels exist. The common generator capabilities are:

| Capability | Values |
|---|---|
| `tools` | `choice` (auto, none, required, named); `parallel` (none, always, switchable) |
| `structured_output` | `dialect` (openai-strict, anthropic-subset, gemini-subset, none) |
| `effort` | `levels`, `default`, `can_disable` |
| `caching` | `mode` (automatic, explicit), `min_tokens`, `ttl` |
| `inputs` | per-modality formats and limits (bytes, pages, duration) |
| `streaming` | whether output streams |

**Class blocks.** Each class has one block of its own. The catalog refuses a field
that belongs to another class.

| Block | Fields |
|---|---|
| `generate` (media output) | `sizes`, `quality`, `formats`, `durations`, `resolutions`, `edits`, `async_job` |
| `classify` | `question_types`, `max_options`, `max_levels`, `max_questions`, `state_window`, `languages`, `calibration {claim, evidence, measured_at}` |
| `rank` | `max_documents`, `max_tokens_per_document`, `max_query_tokens`, `score_range` |
| `embed` | `dims {default, allowed}`, `truncatable`, `normalized`, `dtypes`, `input_roles`, `space`, `batch` |
| `transcribe` | `modes` (batch, stream, session), `languages`, `diarization {max_speakers}`, `timestamps`, `endpointing`, `input {formats, sample_rates, max_duration}` |
| `speak` | `voices`, `cloning`, `languages`, `output {codecs, sample_rates}`, `streaming`, `controls`, `max_chars` |
| `live` | `duplex` (turn, full), `turn_detection`, `audio {in, out}`, `session {max, resumption}`, `tools`, `transcripts`, `voices` |
| `recognize` | `media {types, max_items, max_bytes}`, `outputs` (text, boxes, masks, labels, confidence), `coords` |

**Embedders are bound to a space.** An index pins `(space, dims, dtype)`, so an
embedder in another space cannot replace it without re-embedding everything.

### Endpoint

The host is part of how a model behaves. The same weights score differently at
different hosts because of quantization, serving stacks and tool-call handling.
So the offering is a separate object.

```yaml
kind: Endpoint
model: minimax-m3
provider: openrouter                 # the adapter: protocol plus the variable that holds the key
wire: minimax/minimax-m3             # exactly what is sent; never an alias, never a canonical slug
host: MiniMax                        # the pinned host
region: global
quantization: fp8                    # or unknown
limits: { window: 524288, window_unit: tokens, max_output: 262144, concurrency: 64 }
price:
  - { unit: input_tokens, usd_per_million: 0.30 }
  - { unit: cache_read.input_tokens, usd_per_million: 0.06 }
  - { unit: output_tokens, usd_per_million: 1.20 }
compliance: { zdr: true, no_training: true }
```

**Price.** Price is a list of items, and every item names its unit. A single price
field whose unit silently changes with the class is a known trap. The units are:

- tokens, named as OpenTelemetry's GenAI conventions name usage
  (`gen_ai.usage.*`): `input_tokens`, `cache_read.input_tokens`,
  `cache_write.input_tokens`, `output_tokens`, `reasoning.output_tokens`;
- audio: `audio.input_tokens`, `audio.output_tokens` (OpenTelemetry), and
  `audio_second`;
- other: `character`, `image`, `megapixel`, `video_second`, `page`, `query`,
  `request`, `session_minute`.

An item may carry a condition in `when`: above a context size, in a service tier,
in a region, or in a time window.

**Limits** always state their unit (tokens, seconds, bytes or characters). The
window is that host's window, not an aggregate across hosts.

### Verification

What a vendor declares is a claim. It is used only to build a request.

What was measured is kept in a separate history:

- **Keyed by** the endpoint's address, the probe-suite version and the date.
- **Contents:**
  - pass or fail for each required capability;
  - scores against a reference: tool-call accuracy, schema validity, whether
    effort is honored, cache hits.
- **Expiry.** A verification expires like any point-in-time measurement.

**Selection reads only what was verified.** The probe suites live in `evals/`.

## Laws

1. **A descriptor is an object in the history, and its address is its identity.**
   Any change produces a new address, and a new address must be verified again.
   Nothing is edited in place.
2. **Aliases never reach the wire.** A `-latest` name or a floating id is resolved
   into a pinned snapshot when the catalog is built. The wire value is the
   router's request id, never its canonical slug.
3. **Class is required and single.** A field that belongs to another class is
   refused.
4. **Capabilities are typed values; prices and limits carry units.**
5. **Declared and verified are separate.** Selection reads only what was verified.
6. **Lifecycle is enforced.** The machine warns sixty days before a model's
   retirement and refuses the model after its shutdown.
7. **Every call records what served it:** the endpoint's address, plus the model
   and provider the response reports.

## What a routine says about its model

```yaml
model:
  class: classifier                  # default: generator; the class decides what the answer is and how the routine runs
  needs: { max_options: 12 }         # required capabilities, as typed predicates
  effort: high                       # an abstract level; binding maps it to the nearest allowed level and records what was sent
  select: { tier: main }             # labels
```

- **A routine never names a provider, a wire id or a host.** If it did, its source
  would stop being portable.
- **A routine that needs one particular model uses a narrow selector,** such as
  `select: { family: jev }`. There is no separate pin field. When the assembly
  cannot satisfy the selector, the machine refuses honestly and never silently
  substitutes another model.
- **A routine that says nothing** runs on a generator: the one labelled
  `default`, or else the assembly's only generator.

## What the assembly binds

Today an assembly declares each model under a label with its class, provider and
wire id:

```yaml
models:
  default: { class: generator, provider: openrouter, wire: deepseek/deepseek-v4-flash }
```

A routine binds only to a model of the class it names. It selects one by
`select: { tier: <label> }`; without a selector it gets the model labelled
`default` when that model is of its class, or else the only model of its class.
Anything else is refused at installation. The fuller binding below is the
target:

1. Each role or label binds to an ordered list of endpoints: a primary, then
   fallbacks.
2. An endpoint is eligible only when its verified capabilities cover the routine's
   `needs`.
3. Effort is mapped to the nearest level the endpoint allows, and the value sent is
   recorded.
4. Lifecycle warnings and refusals apply at binding time.
