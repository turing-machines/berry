# OpenAI Realtime model sessions

This optional component supplies a bounded **text** session profile through the
existing ModelCatalog. It uses the official `openai/realtime/ws` SDK and its `ws`
peer dependency. Credentials stay in the existing ModelCredential/Secrets path.
The package index advertises `berry/openai-realtime@1`; no default assembly enables
it or grants model access automatically.

Each SessionResource opens one SDK connection, without inference. Acknowledged
instructions, function schemas, text output, disabled VAD and disabled context
truncation are required before readiness. Every response requires an admitted
`respond` command. The use never runs tools, changes prompts, reconnects or replays
uncertain inference. Its bounded invocation occupies one ordinary Tool slot.
Allow at least two available slots for a prompt and its commands, and additional
slots for nested sessions. The invocation deadline and shared call budget still
apply. This is a finite session profile, not an unattended service.

| Boundary | Current limit |
| --- | --- |
| Session lifetime | 120 seconds |
| Responses per use | 16 |
| Preparation / command | 32 KiB / 64 KiB |
| Instructions / tools | 16,384 characters / 16 functions |
| Connect or configuration acknowledgment | 10 seconds |
| Response observation | 45 seconds, also bounded by session lifetime |
| One incoming WebSocket message | 256 KiB |
| Received semantic events / bytes per use | 4,096 / 4 MiB |
| SDK outgoing queued bytes | 128 KiB before admitting another event |
| Graceful close before local termination | 500 ms |

Local socket closure is observed and joined. It does not prove a remote inference
stopped at that instant. Unknown effects and charges survive loss or cancellation.
Usage records each response against its actual sender call and original session,
input message, tariff and complete response observation. Duplicate completions do
not add charges. Missing or incompatible usage counters remain unpriced. The
existing spending threshold is an estimate, not a hard spending cap.

The current description selects `gpt-realtime-2.1`, text-only IO and an adapter
output cap of 4,096 tokens. Its model name is the provider's published identifier,
not proof of immutable upstream weights. Context/pricing were read from the
[official model page](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)
on 2026-10-06. The
[conversation protocol](https://developers.openai.com/api/docs/guides/realtime-conversations)
documents explicit response creation and client-executed function calls. Newer
Live delegation protocols and Gemini Live are separate profiles; this adapter
does not claim their semantics.

Native prompts use ordinary frontmatter. Required `machine.call.read` and `machine.call.send`
connections are captured at preparation and must fit the saved ceiling; they are
not offered as model tools unless the author separately declares them.

```markdown
---
name: analyst
description: Answer a bounded question in a stateful model session.
model:
  provider: openai-realtime
  id: gpt-realtime-2.1
  max_output_tokens: 1024
tools: [lookup]
---
Use lookup when evidence is needed. Return a concise answer grounded in its result.
```

The supplied `lookup` is an ordinary declared Tool or another prompt/code routine.
`model.select: {operation: generation, interaction: session}` also works. Each
prompt has its own preparation, context and tool set. Function batches go through
ordinary Control admission and are joined by call identity and request order.
The first profile ends after the prompt's final response and joined session close.
It refuses conversation resume, runtime instruction templates, compaction,
configuration routines, structured output, input/output Ports, transfers and
asynchronous tool protocols before opening the provider.

`tests/model-session.test.ts` uses isolated MemoryStore machines, two separately
configured models/prompts, and the actual official SDK against a controlled local
TLS peer. It checks delegation, access, exact retained dependencies, accounting,
duplicate observations, pressure, timeout, cancellation and loss. The test creates
a temporary certificate using OpenSSL. This is protocol and mechanism evidence;
it does not certify actual provider responses, task quality, WAN behavior or
voice. Audio attachment, continuous input billing, autonomous responses, playback
interruption and call UX remain separate gates in
[Capability composition](../../docs/CAPABILITY_COMPOSITION.md#28-live-models-and-composed-routines).
