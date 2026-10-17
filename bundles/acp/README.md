# Harness conversation

The [session continuation architecture](../../docs/HARNESS_SESSION_CONTINUATION.md)
defines the pending structured opening and imported-transcript extensions for
existing native conversations. The current bundle behavior is described below.

This optional package is a deterministic code Conversation over the configured
`acp.session` capability. The native harness owns its agent loop. Berry supplies
ordinary conversation history, streamed answers, advisory activity, permission
controls, declared session settings, supported attachments, forms, browser consent, command suggestions,
drafts and agent projection.
The exact Tool targets are captured by normal preparation; no vendor names or
ACP parsers belong in the shared client.

Install the reviewed `berry/acp@2` component as `acp` and retain an explicit
machine ceiling for `acp.converse`, `machine.call.read`, `machine.call.send`, `machine.call.cancel`,
`machine.user.request`, `machine.user.terminal`, `machine.ui.unpublish`,
`machine.ui.publish`, `machine.ui.send`, `machine.session.read`, `machine.session.state.read` and `machine.session.state.write` before preparing
this bundle, connecting its abstract `acp.session` name to the exact `acp.converse`
binding. Select the public conversation
through Installations. Discovered installations use the existing Agents Add flow
with `berry/harness@2` and a captured binding for that exact installation.
New Add reviews include these capabilities. The explicit version-1/2/3/4/5/6 to version-7
conversation update shows its UI access before changing the selected package and
ceiling atomically. Existing preparations, native associations and conversations
remain exact; only a new conversation uses the reviewed package. Revoked existing
permissions refuse the update. Passive discovery never grants access.

Version 7 selects the attachment-aware binding. Small supported text/images/audio
remain embedded ACP content; other attached bytes and uploaded file references
are made available to native tools through verified workspace files. This includes
PDFs and binary documents even when the bridge cannot forward embedded blobs.
The same client composer accepts both paths without a harness-name condition.
Delivery limits, host path resolution and retained-file ownership are specified
by the [ACP component](../../components/acp/README.md#file-delivery).
The version-6 update explicitly replaces the fresh preparation's `.delegate`
connection and grant with `.converse`; the host retains the preceding grant for
accepted historical preparations. It does not rewrite an existing conversation.

Version 6 retains a public invocation's initial input in the ordinary conversation
queue. After the settings inspection it sends that input once through the same
native prompt path as subsequent Port messages. Opening an empty conversation
still performs no inference. This lets ordinary `machine.session.open` deliver the
first routed request without a second send or a harness-specific routing branch.

The native session receives its captured `load` and UI Tool definitions over the
same scoped MCP bridge as other Berry Tools. `load` reads the immutable installed
catalog advertised by `machine.ui.publish`; no second catalog or Berry model is needed.
The external composition explicitly forwards `machine.ui.publish` output into Conversation.
Its transport guidance selects explicit publication, because the native model
inline-spec producer does not attest arbitrary ACP text. JSON printed in a text
response confers no rendering or action authority.

Canonical Berry action names remain distinct from an MCP client's invocation
prefix. The composition advertises both the direct `machine.ui.send` shape
and its existing prepared `a2ui_input` export. The latter accepts A2UI's action
envelope and sends only `message.action.context.content` to the original attached
session. It is a finite handler with explicit input access, not another agent,
renderer, registry or implicit protocol conversion. The exact prepared root comes
from `machine.session.read`; it is provenance, never additional authority.

Forms may bind `machine.ui.send` with explicit thread input access. Their
actions retain the original session, exact Tool Target, allowance and request
receipt through ordinary UIActions/Surfaces and Control. State tools retain only
this session's data. Neither rendering nor reopening a form invokes inference.
The shared renderer's existing placement limits apply: local desktop and explicitly
same-device web routes render catalog documents; remote hosting and native mobile
renderer delivery require their own qualification. This is not a claim of full
ACP or MCP Apps conformance.

Declared elicitation forms and URL consent reuse the shared input publication,
State drafts and action outbox. The full destination is shown before explicit
browser opening; consent does not establish native authentication success.
Forms distinguish accept, decline and cancellation. Requests close after the
original answer or turn ends; inert History never reopens an external URL.
Concurrent or unsupported native questions refuse rather than choosing a user
answer. These are ordinary non-secret forms; credentials belong in native auth.

Native operation permissions are one plain question presented by the ACP
component: "Allow <agent> to <what the ACP tool kind does>?", with the operation's
own title as its `details` and the agent's once-options, named as the agent names
them, as the answers. The original request stays in the component's event. No
option is selected by default; a subject over 24,000 characters refuses without
clipping operation data or granting access. Version 11 presents the component's
question; earlier versions keep their own retained presentation.

Opening inspects declared settings without sending a prompt. Its root
`conversation.activity` distinguishes preparation from responding; the existing
Control execution observation determines whether any work is still running.
An idle observation clears the shared client indicator even when no new Port
message accompanies it. Reopening retained history does not imply active work.
The delegated Resource may retain its bounded idle native connection between
confirmed uses; the conversation does not own another process or session registry.
Select/boolean
controls use ordinary recorded input and the same durable client outbox as Send;
they preserve the unsent draft. Configuration input is retained in the existing
code continuation and explicitly supplied to later operations. Each operation
checks the native declarations before applying that input, so a process-local
model/mode choice cannot silently revert before inference. There is no separate
preference store or assumption that native selectors persist on disk.

Text, capability-gated inline media/files and bounded one-time permissions are
supported. A multipart prompt is accepted completely or refused before dispatch;
there is no text-only fallback. Refusal returns current settings and permits a
new explicit input. Oversized permission descriptions refuse before approval.
Ordinary code continuation restores prior receipts and outputs without
dispatching accepted calls again.
Since version 15 each finished request ends the conversation's position: it
continues as a new one from its open session (`resume` with `opened`), so a
step replays only the current turn and its compute stays bounded however long
the conversation grows. A message taken during the turn stays in its position.
Version 13 continues an interrupted turn (host restart, lost process, failed
admission) in the same native session: its result stays unknown, the component
releases the session once its processes are confirmed stopped, and the
conversation sends one new prompt asking the agent to continue from its own
record without repeating completed steps. At most two continuations follow one
request; after them, or after a user cancellation, the person gets a plain
reply and the session is kept. Every request, including a failed one, ends with
a `response.completed` reply, so a routed caller always gets an answer.
A question never stops reading the turn. While it is open, the person answers
through the published question or with plain text naming an option (or its
number); dismissing a permission sends the agent's `reject_once` option. If the
question cannot be published, it is posted as plain text with numbered options.
Other messages during a turn wait for the next turn.
Version 5 offers an explicit `conversation.restart` input when native continuity
is unavailable: a peer that cannot restore sessions, or cleanup that could not be
confirmed. It keeps the Berry session, messages and unsent draft, and prepares
a fresh native session without repeating the interrupted request. The old claim
stays unresolved in its original State/History; no native continuity is invented.
Restart uses the ordinary durable outbox, including delivery and acknowledgment
loss. Its protocol envelope is retained as input but is not rendered as a chat
message. A later user message is a separate admitted prompt.
The composition projects native text observations immediately, commits text before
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
access, finite limits, custody and evidence boundaries. Its `.interact`, `.connect`,
`.operate` and `.delegate` profiles add elicitation, native sign-in, filesystem/
terminal callbacks and captured Berry Tools while preserving predecessor Targets.
Updating a component does not add new grants to an existing preparation.
Additional native runtimes and operating systems require independent acceptance. Run the
`acp-client-projection` evaluation for the actual shared web client with an
independent ACP process; it does not qualify installed native CLI behavior.
