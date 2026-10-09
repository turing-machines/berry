# Harness conversation

This optional package is a deterministic code Conversation over the configured
`acp.session` capability. The native harness owns its agent loop. Berry supplies
ordinary conversation history, streamed answers, advisory activity, permission
controls, declared session settings, supported attachments, command suggestions,
drafts and agent projection.
The exact Tool targets are captured by normal preparation; no vendor names or
ACP parsers belong in the shared client.

Install the reviewed `berry/acp@1` component as `acp` and retain an explicit
machine ceiling for `acp.session`, `read_call`, `send_call`, `cancel_call` and
`request_user_input` before preparing this bundle. Select the public conversation
through Installations. Discovered installations use the existing Agents Add flow
with `berry/harness@1` and a captured binding for that exact installation.
Do not broaden an existing user's permissions or change default installations.

Opening inspects declared settings without sending a prompt. Select/boolean
controls use ordinary recorded input and the same durable client outbox as Send;
they preserve the unsent draft. Configuration input is retained in the existing
code continuation and explicitly supplied to later operations. Each operation
checks the native declarations before applying that input, so a process-local
model/mode choice cannot silently revert before inference. There is no separate
preference store or assumption that native selectors persist on disk.

Text, capability-gated inline media/files and bounded one-time permissions are
supported. A multipart prompt is accepted completely or refused before dispatch;
there is no text-only fallback. Refusal returns current settings and permits a
new explicit input. An uncertain operation instead blocks continuity. Oversized
permission descriptions refuse before approval. An uncertain turn blocks further
prompts; restarting the machine does not repeat it. Ordinary code continuation
restores prior receipts and outputs without dispatching accepted calls again.
The composition projects native text chunks immediately, commits text before
intervening reports/questions, and preserves partial text before a failure notice.
Loaded native transcript stays in child History; it cannot duplicate chat output.
Native tool patches and full plans become bounded `activity.report` snapshots.
These are read-only agent reports, not admitted Berry tools or verified file
changes. Oversized details are visibly abbreviated; original events remain in
Activity. Commands use `conversation.commands`; selecting one edits the ordinary
draft and does not send it. No ACP SDK or harness-specific renderer is needed.
The active profile needs at least the ordinary concurrency used by its prompt,
Control reads/writes and UI action. The controlled integration uses four slots.

Read [the component contract](../../components/acp/README.md) for native profile
access, finite limits, custody and evidence boundaries. The revision-2 component
adds this operation while preserving the complete original `.prompt` Target;
captured predecessor conversations keep that exact contract and their History.
Updating a component does not add the new grant to an existing preparation.
Client callbacks, authentication UI and broader platform acceptance remain
separate gates. Run the
`acp-client-projection` evaluation for the actual shared web client with an
independent ACP process; it does not qualify installed native CLI behavior.
