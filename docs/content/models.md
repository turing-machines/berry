---
title: Models and tools
description: Choose the model your agent uses and the tools it can call.
---

A Markdown routine containing only instructions uses the runtime’s default generation model. Choose a default for each operation or pin a model in an individual routine. [Routine frontmatter](/routines#frontmatter-fields).

## Choose a model

On a local runtime, run `berry runtime models` to open the setup wizard before starting a model agent. The CLI can also prompt during an interactive launch. The wizard saves the provider API key in the selected runtime’s vault. A routine calls its configured model through Berry, and the provider adapter uses the credential. [Runtime secrets](/configuration#runtime-secrets)

Once configured, the wizard shows the runtime’s defaults by model kind. Use ↑ and ↓ to highlight a row. Press → or Enter to open an operation, then choose its default model. Press ← to go back or Esc to cancel.

Open **Providers** on a local runtime to manage connections. Select a saved connection or add a provider key. Berry Gateway is unavailable until Berry Cloud launches (TBA). OpenAI also offers **Sign in with ChatGPT**. Use `berry runtime models generation` to open the generation list directly. Use `classification` for finite decisions and `embedding` for numerical representations of input. A Markdown routine selects classification with `kind: classification` and declares its choices in `outputSchema`.

Set a default with `berry runtime models generation MODEL`, using an ID from the list. Add `--provider PROVIDER` if more than one provider offers that ID.

## Three-level model resolution

The host resolves each Markdown routine against the models available to its session. Model selection follows this order.

1. **Session selection.** Set `models` by slot in `startSession`. To change subsequent calls, use `configureSession` in the SDK or [`session_configure`](/tools#sessions) in a routine with permission to manage the target.
2. **Agent selection.** A named slot in `berry.json` can specify `kind`, `description`, `config` and a `provider` and `model` pair. In frontmatter, use `modelSlot` to select a slot or set both `provider` and `model` to pin that routine. The two forms are mutually exclusive. A pin stays independent of changes to the default slot.
3. **Runtime default.** Each model kind has its own default. Generation uses the `default` slot and classification uses `classification` unless you select another slot of the same kind.

For example, declare `"models": {"review": {"kind": "generation"}}` in `berry.json` and set `modelSlot: review` in a Markdown routine. Use `listSessionModels` to inspect the available choices. To switch just that slot, an authorized routine can pass this input to `session_configure`, substituting the session ID and an available model.

```json
{
  "sessionId": "SESSION_ID",
  "slot": "review",
  "model": {
    "provider": "PROVIDER",
    "model": "MODEL_ID"
  }
}
```

Omitting `slot` selects the primary slot. Supply `model`, `config` or both. Setting `model` to `null` restores the model selected at admission. Compatible settings can remain in effect. A switch drops incompatible saved settings and validates any new settings against the selected model. To clear a single setting, pass its key with a null value in `config`, for example `{"config":{"effort":null}}`. [SDK example](/sdk#change-a-session-model)

## Model defaults API

The management API addresses one runtime. `POST /models/list` with `{}` returns an array of default model rows. Pass a `kind` such as `generation` to list candidates. A retained model that is no longer available is marked `unavailable`. Include `"view":"settings"` for the supported providers and their connection status. Each provider reports `connected` and may give a `reason` when verification fails. A kind's candidate list contains models from connected providers. For a passive read, send `{"view":"preview","kind":"generation"}`. This returns `configured`, `model` and optional `config` using local configuration and already observed offers, without contacting a provider. `configured` reports whether credentials are present. The connection can still fail when used. `model` is `null` until the default is known.

`PUT /models/default` accepts `{"kind":"generation","provider":"openrouter","model":"…"}` and returns the selected row. Include `"view":"settings"` to receive settings in the same response. Each kind retains its own choice across provider and credential changes. These settings govern new admissions. An exact provider and model declared by an agent stay bound to that requirement. Provider credentials are supplied in local custody. Both endpoints require runtime management access.

## Give the agent a tool

List a host operation, local routine or dependency entry under `tools`. For example, a routine can offer a local `./tools.mjs#lookup` function alongside `files_search` when the session has workspace access. The model receives the admitted tools and their schemas. Code can also invoke a binding through `ctx.call` and inspect the returned handle's outcome.

[Connect a routine to a tool](/routines#let-the-routine-choose-when-to-call) · [Native operations](/tools) · [Host tools](/external-tools)

In [Berry Shell](/shell#models-and-packages), `/model` selects a session slot and `/effort` adjusts a supported setting. On `berry.code` chats, those choices also save as Shell-level preferences in `shell.sqlite` for subsequent new `berry.code` chats without mutating runtime-wide defaults, which are managed separately in `/runtime` (selecting a new runtime default generation model clears a saved Shell model override).
