# Language Machine: Model Catalog and Selection

Status: configured generation and classification connections are implemented; broader
operations and schema examples remain design direction unless specified below.
Research date: 2026-09-25.

This document extends the [implementation reference](IMPLEMENTATION_REFERENCE.md)
and [structure](STRUCTURE.md). It records the model-catalog research, the
selected boundaries, and the remaining format decisions.

## 1. Direction

The catalog describes the machine's available model computations across
providers. It includes operation contracts, input/output modalities, interaction
modes, accepted settings, limits, and prices. Generation and TypeSafe System One
Jev classification are the first implemented operations.

A routine definition puts model selection and invocation settings inside
`model`. It can name a model and provider explicitly or require capabilities,
such as accepting images. The routine's root `input` and `output` describe its
callable argument and result; they are not model settings. Do not introduce a
second root `parameters` field for the same arguments.
The callable projection and Tool interface are described in
[Tool Definitions, Calls, and Results](TOOLS.md).

Model resolution and input preparation happen outside control. Adapters encode
the selected operation for the concrete API. Control enforces the common call
lifecycle and granted resources without interpreting model names, prompts,
effort levels, price tables, or application flows.

The [direction](DIRECTION.md#substitution-with-evidence) requires three separate
checks for substitution: structural compatibility, required interaction and
lifecycle guarantees, and evaluated task quality. Evaluate the model together
with its settings, routine, tools, and representative inputs. Published catalog
metadata does not establish quality, latency, cost, or required supervision on
that task. Record the scope and limits of the evidence; this principle does not
introduce an automatic evaluator, a new catalog schema, or selection by Control.

## 2. Primary-source findings

The quoted field names below establish the existing vocabulary. The combined
Berry format proposed later is our design, not an external standard.

| Source | Verified representation | Consequence for Berry |
|---|---|---|
| [OpenRouter models](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties) and [endpoints](https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model) | `architecture`, `input_modalities`, `output_modalities`, `context_length`, `supported_parameters`, and `pricing`; separate endpoint records. | Distinguish a model from a particular way of serving it. |
| [OpenRouter image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) | Parameter descriptors distinguish enums, ranges, and support flags. Model metadata aggregates endpoint capabilities; endpoint records specify actual support and billable price lines. | A union of endpoint capabilities cannot validate one concrete request. |
| [Models.dev](https://github.com/anomalyco/models.dev/blob/dev/README.md) | Model metadata is separate from provider entries, with `base_model` references and overrides; modalities, limits, costs, and reasoning options are described. Token costs use USD per million tokens. | Reuse metadata and retain provider differences; convert price units explicitly. |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api) | Model and endpoint discovery, `reasoning_options`, supported parameters, per-token prices, and context-dependent price tiers. | Settings are richer than a reasoning boolean; rates can be conditional. |
| [LiteLLM catalog source](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) | `mode`, capability flags, limits, and cost fields covering different operations and billing units. | Useful coverage reference; avoid making a growing collection of vendor flags the machine's core contract. |
| [Anthropic Models API](https://platform.claude.com/docs/en/api/models/list) | Model information includes `capabilities`, `max_input_tokens`, and `max_tokens`. | Prefer first-party capability information where the relevant API exposes it. |
| [Google Models API](https://ai.google.dev/api/models) | `supportedGenerationMethods`, token limits, and sampling controls. | Supported methods and settings belong to the concrete API surface. |
| [OpenAI Models API](https://developers.openai.com/api/reference/resources/models/methods/list) | The documented response exposes model identity and ownership metadata. A complete settings/pricing descriptor was not found in this response schema on the research date. | Discovery alone does not supply every field Berry needs. |
| [TypeSafe OpenAPI](https://api.typesafe.ai/openapi.json) | System One requests carry `model`, `state`, and `questions`; responses carry answers and usage. | Classification has its own input/result contract, without a fabricated chat transcript. |

The design takes model/endpoint separation from the gateway catalogs, reusable
metadata from Models.dev, and explicit settings validation from schemas. It
does not import any one provider's wire format as the machine contract.

## 3. What one catalog entry describes

Keep three meanings distinct without requiring three class hierarchies:

| Meaning | Information |
|---|---|
| Model identity | Creator, model identifier, revision when exposed, and whether the requested name is an alias. |
| Connection | Serving provider or gateway, API surface, adapter, effective operations, settings, limits, prices, and any upstream routing restrictions. |
| Machine availability | Which connections this assembly configures and permits, with account access and connection status where known. Credentials remain outside the catalog. |

Start with one validated descriptor per model exposed by a configured connection
and API surface. One provider connection can expose many such entries. A flat
record is sufficient; separate shared metadata when duplication warrants it.
Retain the provider's identifier separately from the machine's connection
identity. A gateway identifier does not prove which upstream endpoint will run
the request. Model identity also does not identify a particular account or region.
An explicit provider/model pair must resolve to one allowed configured binding;
if accounts or regions leave several candidates, apply declared policy or report
ambiguity. Do not infer account identity from the model name.

The effective descriptor must describe what the adapter and connection can
actually execute. Published model support alone cannot grant a capability the
adapter has not implemented. Unknown capability information does not satisfy a
hard requirement. Public catalog presence does not establish account access or
current availability.

On 2026-09-26 the development journey selected
`deepseek/deepseek-v4-flash` through OpenRouter. The live
[models endpoint](https://openrouter.ai/api/v1/models) reported text input/output,
tools, and structured output support. The declaration uses a 1,024,000-token
context ceiling (the reported top-provider limit) and conservatively caps output
at 131,072 tokens. Dated prices are catalog observations, not actual invoice
guarantees. This text-only selection does not satisfy the personal assistant's
streaming image-input requirement. Real development acceptance verifies actual
DeepSeek dispatch separately from controlled adapter tests.

Record metadata provenance and observation time. Normalize provider data in the
adapter; use reviewed declarations where discovery is incomplete. Conflicting
sources require a deliberate resolution, not an optimistic union. An assembly
may restrict capabilities but cannot manufacture missing support.

## 4. Operations, modalities, and interaction

Describe these dimensions independently:

- **Operation:** generation, classification, embeddings, ranking, transcription,
  synthesis, or another implemented contract. A model can expose several.
- **Modalities:** accepted input and produced output separately. Image input
  does not imply image generation. Media formats, sizes, and combinations need
  their own constraints when used.
- **Interaction:** finite request, streaming, or bidirectional session. Session
  interruption and closure require lifecycle contracts beyond a streaming flag.
- **Capabilities and limits:** tools, structured results, context capacity,
  output limits, and operation-specific constraints. Validate combinations,
  not only independent flags.

External taxonomy is evidence, not a direct mapping. In the inspected public
catalogs, Jev appears as `text->decisions` in
[OpenRouter](https://openrouter.ai/api/v1/models?output_modalities=all), while
[Vercel](https://ai-gateway.vercel.sh/v1/models) identifies it as `evaluation`
with text modalities. Berry must map these to its classification contract from
the actual request/result semantics. A modalities field alone is insufficient.

Jev questions and state are operation inputs. Native routines put `questions`
beside `model` in frontmatter; the instruction and invocation argument form
`state`, as specified in [Tools](TOOLS.md#10-classification-routine-contract). They do
not become sampling controls or enter Control.

## 5. Settings are validated data

A descriptor needs the accepted settings' types, allowed values, bounds, and
combinations, not just a list of names. Use JSON Schema for structural and
conditional validation; its vocabulary includes
[conditional subschemas](https://json-schema.org/understanding-json-schema/reference/conditionals).
Operation-specific checks can additionally validate constraints against actual
input. Select the schema dialect and supported subset with the implementation.

Illustrative schema for the settings portion of a hypothetical connection:

```json
{
  "type": "object",
  "properties": {
    "effort": { "type": "string", "enum": ["low", "medium", "high"] },
    "max_output_tokens": { "type": "integer", "minimum": 1, "maximum": 32768 }
  },
  "additionalProperties": false
}
```

These levels and bounds are examples, not defaults for every model. Selection
fields are validated separately from invocation settings even though both live
inside frontmatter `model`. Settings schemas must not duplicate routine argument
schemas. An omitted setting is distinct from an explicit zero, false, or null.

`effort` is the proposed shared name, following the user's decision. Adapters
map it to the selected API's documented control:

| API surface | Native setting |
|---|---|
| [OpenAI Responses](https://developers.openai.com/api/docs/guides/reasoning) | `reasoning.effort` |
| [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/effort) | `output_config.effort` |
| [Google Interactions](https://ai.google.dev/gemini-api/docs/thinking) | `generation_config.thinking_level` |

The accepted levels and semantics remain connection-specific. The shared name
does not promise equal compute, quality, or cost across models. Reasoning mode,
enabled/disabled behavior, effort, and a token budget are distinct controls.
Do not silently translate `high` into an invented fixed token budget.

Output limits also need declared accounting semantics. For example, Google's
documented `max_output_tokens` includes thought tokens; it can terminate a
response before useful output is produced.
[Google token limits](https://ai.google.dev/gemini-api/docs/thinking#token-limits-and-max_output_tokens)
Berry should expose a normalized setting only where the adapter can preserve its
defined meaning; otherwise expose a separately documented operation or provider
option. Do not advertise an output-token cap as a monetary budget guarantee.

Explicit unsupported settings must fail validation, never disappear during
serialization. OpenRouter's routing documentation illustrates why this needs
enforcement: `require_parameters` defaults to false and permits routes that
ignore unsupported parameters; true restricts eligible providers.
[OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)
Adapters must also enforce any stricter value or combination constraints.

Provider-only extensions must be explicit, validated, and isolated from shared
settings. Their exact namespace is an open format decision. Do not offer an
unrestricted passthrough that can override the resolved model, credentials, or
machine-enforced limits.

## 6. Frontmatter and resolution

The following fragments use the implemented Berry syntax. Model settings live inside
`model`; root `name`, `description`, `input`, and `output` retain their separate
routine meanings.

Explicit model/provider selection:

```yaml
model:
  provider: openrouter
  id: anthropic/claude-sonnet-5
  effort: high
  max_output_tokens: 4096
```

The model identifier appears in the inspected
[OpenRouter catalog](https://openrouter.ai/api/v1/models?output_modalities=all).
The example still requires a configured connection and validated endpoint
settings. Naming OpenRouter fixes the gateway, not necessarily its upstream
provider. A strict upstream pin requires an explicit supported routing constraint.

Selection by requirements:

```yaml
model:
  select:
    operation: generation
    input_modalities: [text, image]
    output_modalities: [text]
    supported_parameters: [tools]
    context_length:
      minimum: 64000
  effort: high
  max_output_tokens: 4096
```

The format treats explicit identity and `select` as alternative selection forms.
All requirements and supplied settings must hold together on the chosen connection. Tool support
here requires a real tool-call contract, not text that resembles a tool call.
Context capacity is only an eligibility filter; preparation must still validate
the actual encoded request and output allowance against that connection's limits.

Resolution proceeds as follows:

1. Read the definition and obtain a snapshot of configured connections.
2. Resolve the explicit identity or filter by all hard requirements and settings.
3. Apply a declared assembly policy to remaining candidates. An explicit
   preference order is sufficient initially. Report no match or unresolved
   ambiguity rather than inventing a fallback.
4. Prepare and validate the operation's input and effective settings.
5. Record the selected connection, requested/resolved model identity, relevant
   descriptor version, effective settings, and prepared input before dispatch
   through control. Preserve the offered tool definitions and their resolved
   bindings so later responses cannot be interpreted against a different tool set.

Provider encoding may be performed during preparation without importing the
provider into Control. Persist the credential-free request representation and
encoder version needed to dispatch or reproduce that accepted request. Credential
injection is separate. Uploads, discovery, or other IO needed for preparation
are effects, not hidden work inside a supposedly pure compiler. Do not promise
byte-identical transport headers, stable upload handles, or remote replay.

When a connection requires opaque continuation data, retain it under that
adapter's contract and reference it from history. Native tool-call IDs,
signatures, and remote session handles must not be replaced by reconstructed
plain text. Keep their interpretation in the adapter, including the limits of
resuming an expired remote session. For example, Google's stateless interaction
contract requires retaining its thought blocks and signatures.
[Google thought signatures](https://ai.google.dev/gemini-api/docs/thinking#thought-signatures)

Distinguish hard requirements from preferences. MCP sampling's
`modelPreferences` contains advisory hints and priorities, with the client
retaining the final choice. That is a useful interoperability reference, not
sufficient enforcement for a required image input capability.
[MCP sampling](https://modelcontextprotocol.io/specification/2025-11-25/client/sampling)

A catalog refresh must not silently rebind an existing execution or retry.
Changes apply to future calls through an explicit recorded selection. A fallback
to a different target creates a new call; it cannot mutate an admitted call's
target or arguments. Gateway-internal routing remains part of the declared
connection policy, with visibility limited by that protocol. Record any upstream
identity the response exposes; retain uncertainty when aliases or gateway routing
prevent an immutable revision pin.
Recording request bytes does not guarantee repeatable output, remote
deduplication, or absence of repeated charges. Call identity remains independent
of equal model settings or equal input values.

## 7. Pricing and usage

Pricing belongs to the connection's descriptor. Store enough information to
interpret a rate unambiguously:

| Information | Examples |
|---|---|
| Billable quantity | Input/output tokens, cache reads/writes, images, audio/video duration, requests. |
| Unit and currency | USD per million tokens, USD per image, USD per second. |
| Conditions | Context-size tier, cache lifetime, resolution, quality, service tier, or region. |
| Provenance | Source, observation/effective date when available, public list rate versus account-specific rate. |

OpenRouter's image endpoint uses billable price lines; Vercel documents
context-dependent token tiers. These are concrete reasons to avoid reducing
every price to two unqualified input/output numbers.
[OpenRouter image pricing](https://openrouter.ai/docs/guides/overview/multimodal/image-generation),
[Vercel pricing](https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api)

Normalize units before comparison, preserve decimal precision, and keep unknown
distinct from zero. A missing price must not make a candidate appear free.
Keep a small list of applicable rate entries initially; implement only conditions
needed by supported connections. An unsupported pricing condition yields an
unavailable estimate, not a guessed flat rate.

As a dated example, the inspected OpenRouter Jev entry lists USD 0.000000042
per input token and zero output-token cost: USD 0.042 per million input tokens.
[OpenRouter public catalog](https://openrouter.ai/api/v1/models?output_modalities=all)
This is a research snapshot, not a price to hardcode as an enduring law.

Keep the pre-call estimate, reported usage, calculated cost, and provider-reported
charge distinguishable. A rate snapshot explains an estimate; it does not freeze
the provider's eventual invoice. Avoid counting included reasoning or cached
tokens twice. Track billable attempts independently from the single accepted
result; retries and gateway behavior need their own verified billing guarantees.
Control receives generic resource reservations and accounting observations,
without interpreting provider pricing formulas.

A hard monetary limit requires a defensible upper bound before admission,
including permitted retries and outstanding reservations. Without one, report
an estimate and enforce only the bounds the connection supports, or reject work
that requires a strict cap. Unknown usage after cancellation is not zero usage.
Adapters must expose transport retries and observed attempts to accounting;
invisible retries must not bypass the machine's admitted limits. Do not claim
control over unobservable attempts inside a gateway.

## 8. Ownership and first implementation

| Home | Responsibility |
|---|---|
| `machine/models/` | Descriptor and operation contracts, catalog state, capability matching, and settings validation. |
| `routines/` | Parse `model`, apply declared selection policy, prepare calls, and consume operation results. |
| `adapters/` | Discover/normalize external metadata, implement operation contracts, encode native settings, and report usage. |
| Assembly/composition | Supply available connections, credentials, selection policy, and any explicit fallback policy. |
| `machine/control/` | Common call lifecycle, permissions, cancellation, and granted resource enforcement. |

Begin with explicit descriptors for working generation and Jev connections,
typed settings validation, exact selection and capability filtering, a declared
preference order, and prices sufficient for those connections. Automatic market
catalog synchronization, quality ranking, and cost optimization can follow.
Listing a future operation does not constitute implementing it.

The first behavioral witnesses should cover an unsupported effort, a required
image input, incompatible capability combinations, unknown pricing, duplicate
calls with equal inputs, and a catalog refresh during execution. Verify adapter
encoding separately from selection. Task quality and live provider billing
require their own evaluations; metadata and mock tests cannot establish them.

## 9. Initial implemented catalog

[ModelCatalog](../machine/models/catalog.ts) holds an immutable configured set of
generation and classification connections. Each descriptor records its connection
ID and deployment version, provider and model ID, operation, modalities,
interaction, context limit, settings schema, defaults, pricing, source, and
observation date. Generation additionally declares tool and structured-output
support and its output-token limit; classification rejects those fields rather
than declaring fictitious generation capabilities. A model call's binding version includes
the descriptor. The deployment version must change when its account or adapter
behavior changes. Descriptors do not contain credentials.

The configured catalog lives in [assemblies/models.yaml](../assemblies/models.yaml),
not TypeScript. Its root fields are `models` (descriptor list) and `preference`
(ordered connection IDs). [Composition](../composition/models.ts) loads YAML 1.2,
validates every declaration, and constructs selected adapters with injected
keys. Unselected connections are not installed by the assembly. Unknown fields,
unsupported selected providers, duplicate connections or YAML keys,
aliases, unsupported tags, invalid settings/defaults, and invalid preference IDs
fail loading. Prices must be quoted decimal strings; null means unknown.
The CLI assembly names its catalog path and selected connection IDs, as defined
in [Assembly](ASSEMBLY.md). This is
configured availability, not automatic discovery or proof of account access.

Frontmatter supports either provider plus model ID, or `select` requirements.
The implemented requirement fields are operation, interaction, input and output modalities,
supported parameters, and minimum context length, as illustrated above. Only
generation and classification are executable in this slice. Requirements and supplied settings must
hold together; unsupported explicit choices fail. Multiple matches require a
declared connection preference. Descriptor defaults are overridden by explicit
routine settings, with omissions distinct from zero, false, or null.

Settings use the existing limited schema validator. The catalog additionally
checks the output allowance against the descriptor; the adapter checks its own
supported values and combinations. Arbitrary provider-option passthrough is not
implemented. Context length is an eligibility filter; this first adapter relies
on the provider to reject an oversized encoded request and does not silently
truncate it. Native routines can declare usage-triggered context compaction;
see [Context](CONTEXT.md). Generation adapters retain provider usage fields and
normalize `total_tokens` from observed input/output counters, including separate
Anthropic cache buckets. Missing counters remain unknown. This observation
does not predict the next request's size; local token counting remains future work.

Pricing is a list of decimal-string rates with quantity, unit, and currency;
null means unknown. The descriptor's source and observation date cover the rates.
The supplied [connection declarations](../assemblies/models.yaml) record the
reviewed base input/output rates for direct Anthropic Haiku and OpenRouter
Haiku/Sonnet connections, and OpenRouter Jev.
It enables no caching, batch, or regional pricing options. These are dated list
rates, not account-specific charges or a monetary reservation. Conditional rates,
cost calculation, monetary limits, and discovery refresh remain future work.

The [generation boundary](../machine/models/generation.ts) adds pure request
preparation to the common Tool interface. Its prepared value enters the ordinary
call path before network IO. The adapter owns provider formatting and opaque
continuation; generic routine execution consumes normalized completion and tool
requests. No provider SDK or request field enters Control.

The [Anthropic adapter](../adapters/anthropic/generation.ts) uses the official
`@anthropic-ai/sdk` for Messages. The [OpenRouter adapter](../adapters/openrouter/generation.ts)
uses the official `openai` SDK with `https://openrouter.ai/api/v1` as its base URL;
it does not use the OpenRouter SDK. OpenRouter documents the compatible
[OpenAI SDK route](https://openrouter.ai/docs/quickstart). SDK request and response
extensions are preserved; OpenAI documents that extra values are sent "as-is"
in its [SDK README](https://github.com/openai/openai-node#undocumented-request-params).
SDK imports are limited to these adapters.

Both adapters support finite text, client tools, structured output, and reported
usage. They disable SDK retries, receive cancellation, and reject redirects.
HTTP errors produce bounded diagnostics without copying provider error bodies;
transport loss remains uncertain under the common Tool contract. OpenRouter
requires parameter support and disables provider fallback; naming the gateway
does not pin an upstream provider. The recorded result includes reported serving
metadata and opaque continuation. [Native media input](MEDIA.md) compiles text
and MIME-typed content parts for each selected connection without stringifying
media as JSON prose. The YAML catalog includes image/file generation connections
and Gemini for audio/video input.

[Tool definitions](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
name `name`, `description`, and `input_schema`;
[structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
name `output_config.format`. These are adapter fields, not new frontmatter fields.

### Streaming generation

OpenRouter generation additionally implements `interaction: stream`. This is
one finite generation call with intermediate output, not a bidirectional model
session. The descriptor must include the existing output-only `port` declaration
and its limits; `ModelCatalog.bindings` copies that declaration into the pinned
Tool target. Request-mode connections do not declare this stream port, and
classification remains request-only. No provider or generation behavior enters
Control, and native routine steps still advance only on the final call outcome.

The YAML catalog includes `openrouter-haiku-stream`, alongside the request-mode
connection to the same model. These are explicit serving configurations; their
interaction and limits participate in binding identity. Existing preference
keeps request-mode selection unchanged. A native routine can require streaming:

```yaml
model:
  select:
    operation: generation
    interaction: stream
    input_modalities: [text]
    output_modalities: [text]
  max_output_tokens: 512
```

The adapter prepares `stream: true` and `stream_options.include_usage` before
the recorded call. OpenAI names streamed changes `delta`
([Streaming responses](https://developers.openai.com/api/docs/guides/streaming-responses));
OpenRouter documents `finish_reason`, including its repetition in the final
usage frame ([Streaming](https://openrouter.ai/docs/api_reference/streaming)).
These sources were checked on 2026-09-25. A repeated, content-free finish with
usage is accounting evidence, not a second completion. Both that gateway shape
and an empty-choice usage frame are accepted. A missing usage frame stays
unknown usage, never zero usage or zero cost.

The official OpenAI SDK owns HTTP, SSE framing and cancellation through
`chat.completions.create`. Berry assembles the gateway's streamed fields in
[stream.ts](../adapters/openrouter/stream.ts), then runs the same result
normalization and schema validation as finite requests. The SDK's high-level
stream helper overwrites unknown delta fields and auto-parses unfinished
structured output; these behaviors were checked in the installed SDK and with
HTTP witnesses. Using the lower-level SDK stream preserves the explicit
incomplete/refused outcomes and OpenRouter reasoning fragments without copying
an HTTP client or SSE parser.

Output port messages contain plain assistant-text fragments. The first nonempty
fragment is published immediately; later text is coalesced until 256 UTF-16 code
units, 50 ms, or successful stream termination, whichever happens first under
the host scheduler. These are adapter batching choices, not core laws or model
settings. Timers use an injected clock. An individual provider chunk can exceed
that batching threshold; cumulative serialized chunk bytes are bounded by the
connection's port byte allowance, in addition to the ordinary recorded message
and byte bounds. This accounting includes reasoning and tool arguments that are
not displayed. It is not a bound on SDK/network framing buffers or a monetary cap.

Consumers may subscribe to the model **call ID**. An output-enabled native routine
explicitly forwards its primary model call's fragments to its own **execution ID**
through the shared [port contract](PORTS.md#explicit-call-output-forwarding).
Other child output remains private unless explicitly connected. For structured generation,
fragments are the model's raw JSON text, while the final result is validated and
may reverse the provider's scalar wrapper. Partial text is not a validated final
answer. Reasoning and partial tool arguments are not display messages. Tool
arguments and ordered `reasoning_details` are accumulated before returning a
result; offered tool schemas are checked before the routine can dispatch tools.
Unsupported content-bearing extensions fail rather than silently disappearing
from the next request. Media generation output and bidirectional sessions remain
future work; native media input is described in [Media](MEDIA.md).

Errors, cancellation, deadline and failed port publication abort the SDK stream.
No automatic retry or model fallback is added. Accepted fragments remain in
history after interruption; reopening an incomplete external generation retains
the normal `unknown` outcome. Closing the connection does not prove that remote
processing or billing stopped. The final usage and provider identity are retained
when received.

The [streaming HTTP witnesses](../tests/generation-stream.test.ts) use the real
SDK with split SSE bytes, timed fragments, repeated finish/usage, tool calls,
reasoning continuation, cancellation, quota failure, interruption, malformed
streams, structured output, truncation and refusal. A reasoning/tool witness
failed when SDK parser-only fields leaked into the next request; they are absent
from the gateway accumulation. Truncation and refusal witnesses also exposed
the high-level helper's exception behavior before the switch to SDK chunks.

`npm run test:live -- openrouter-haiku-stream` ran three real cases successfully
on 2026-09-25: text before its final result, generation → word-count → generation,
and cancellation after the first output fragment. There were four HTTP requests,
without retries. Reports and SQLite histories are at
`/tmp/berry-models-live-aIiEag/`. The serving provider reported Amazon Bedrock;
remote cancellation and billing cessation were not established by this check.
An independent SQLite read verified one dispatch and one completion per call,
text-fragment order before completion, and equality with each completed text
result (`independent-journal-check.json` in the same artifact directory).
`npm run check` passed all 122 tests and checked 38 source files after this change.

## 10. Implemented classification connection

The `openrouter-jev` declaration selects `typesafe/jev-1.13` with operation
`classification`, text input, decisions output, and finite request interaction.
The public catalog inspected on 2026-09-25 reports a 32,000-token context and
USD 0.042 per million input tokens, with zero output-token price. A zero output
price does not mean zero output usage. The initial settings schema accepts an
empty object; questions and state are call inputs, not model settings.
[OpenRouter catalog](https://openrouter.ai/api/v1/models?output_modalities=all)

The [classification adapter](../adapters/openrouter/classification.ts) uses the
official `@typesafe-ai/sdk` with `https://openrouter.ai/api` and its native
`/v1/systemone` route. OpenRouter documents this SDK connection explicitly.
The OpenAI SDK remains the generation transport; the OpenRouter SDK is not used.
[TypeSafe integration](https://openrouter.ai/docs/guides/community/typesafe-sdk),
[official SDK](https://github.com/typesafe-ai/typesafe-sdk-js)

Preparation retains the exact state, questions, and model ID before dispatch.
The adapter disables SDK retries, bounds each attempt to ten seconds, and
propagates caller cancellation. It validates supported question limits and
complete answers, retaining provider usage and reported identity in the common
result. Classification never invents a conversational continuation or text stop
reason. [Tools](TOOLS.md#10-classification-routine-contract) defines the native routine
contract and its checks.

`npm run test:live` exercises configured connections against real providers;
its report distinguishes passed, failed, and unavailable cases. Passing these
small integration cases is not evidence of calibrated probabilities or task
quality across applications.
