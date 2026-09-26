# Context selection and compilation

The execution owns pending work. A context is a selected view of completed
information supplied to a model. Changing that view does not change execution
identity, permissions, calls, child executions, or original history.

Context also retains optional explicit content references independently of the
conversation window. [Addressed content](CONTENT.md) owns loading and native
presentation; `Context.retain` adds or removes a reference without rewriting
turns. `append` and `select` preserve these references. Native routines resolve
them through their injected readable graph and supply labeled user content and
already-granted interfaces in the prepared request.

## Names and boundary

Anthropic calls the mechanism "Context editing" and describes keeping the
"full, unmodified conversation history" on the client.
[Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)
Berry uses context, selection, and summary for its own explicit client-side
mechanism. The selection representation below is a Berry contract, not an
implementation of Anthropic's API. Policy remains program behavior.

`machine/context/Context` owns an immutable view of completed generation/tool
exchanges. `routines/` owns native execution progress and invokes an explicitly
composed, deterministic context policy. Control knows neither. Classification
continues to compile its own state/questions input; a future realtime adapter
will have its own input and lifecycle contract.

## First selection contract

A context contains `turns` and `selection`. Each completed turn has the machine
generation call's `id`, its normalized response (including opaque continuation),
and all results in the model's requested order. Incomplete exchanges cannot
enter this context. The current pending exchange stays separately in routine
state, including while an attached child runs.

An exchange may also carry the input `messages` shown before its response.
Their port IDs remain in recorded context; adapters send their content as user
messages. OpenRouter's primary schema names `messages` and `role: 'user'`.
[Request schema](https://openrouter.ai/docs/api/reference/overview), checked
2026-09-25. Message content never becomes a tool result or a system instruction.
A completed assistant answer with no tool results can be retained when new
input requires continuation. Refused or incomplete responses are not resumable
context exchanges in this contract.

Messages for the current generation stay in routine state until its exchange
completes. The next request's messages follow every retained exchange; messages
from earlier requests keep their original position before their response.
Compaction includes those earlier messages with the exchanges it summarizes.
Current unconsumed input stays in the port during compaction and is admitted
to the next primary request, so it cannot disappear into an earlier summary.

[Media parts](MEDIA.md) retain their place in initial input and external user
messages. Built-in text compaction stops before a media-bearing exchange rather
than replacing its evidence with a text summary. Original media input remains
attached to primary requests; the summary prompt includes its MIME notice and
text parts, not base64 bytes. A custom selection policy remains an explicit
program decision and can omit media like other evidence.

Selection is `{ start, summary? }`:

- `start` is an integer from zero through the completed turn count. It excludes
  that many earliest whole exchanges. The remaining suffix retains its order.
- Zero keeps every exchange and cannot carry a summary.
- A positive value may carry a nonempty, program-supplied summary of the entire
  excluded prefix. Without one, compilation emits an explicit omission notice.
- Selecting an earlier start restores original exchanges. No context edit
  deletes history. Arbitrary reordering, partial tool results, and replacement
  of instructions or original input are outside this first contract.

The summary is derived context, never promoted to system instructions. The
adapters encode it as a labeled user message before the retained exchanges.
This label indicates provenance; it is not a guarantee against prompt injection
or a proof of summary accuracy.

## Program composition

`composeRoutines` accepts an optional map from routine name to context policy.
A policy supplies a nonempty `version` and a pure `select(context)` procedure
returning a selection. Its version is pinned in the composition snapshot.
Changing behavior or captured configuration requires changing that version,
just as a code Tool requires a new binding version.

The native composition implementation remains `routine-v1`. Current development
belongs to v1; adding capabilities does not increment this marker. Composition
snapshots still pin sources, models, settings, permissions, and dependencies.

For example, after an application has obtained an authoritative answer from a
child, its policy can select `start: context.turns.length` and supply that answer
as a summary. A program that needs exact recent evidence can retain a suffix.
The policy receives only this execution's completed exchanges and prior
selection. It cannot grant rights or consume pending results. No policy is
installed by default. Native Markdown can declare the usage-triggered policy
below; otherwise it keeps all context. The host API accepts code-supplied
selectors too.

Selection runs before generation, initially and after every requested tool in
the current exchange has a committed result. It never runs in the middle of a
tool batch or while a child is pending. Invalid selection fails the execution
before the next provider dispatch. There is no automatic retry or fallback.
Model-generated summaries must arrive through recorded calls; a policy cannot
perform inference or other IO inside a deterministic step.

## Record and recovery

The routine state records completed exchanges, selection, the pending model
response, messages used by the current generation and pinned composition.
Pending tool outcomes have one owner: the execution's ordered Call projection.
The routine joins that recorded batch only after all outcomes are terminal,
preserving provider call/result order independently of completion order. The selected
provider request is committed in the same step as the selection and any input
consumption. Reopening dispatches the recorded request;
it does not re-run selection to reinterpret an already committed call.

The first implementation retains the complete per-routine transcript in state,
as the previous implementation did. Windowing changes model input, not storage
retention. A large supplied summary can itself exceed the input it replaces.
Moving completed payloads behind history references is a later storage
optimization. Existing addressable history and revision inspection remain the
way to inspect original information; a summary is not a replacement for it.

## Provider compilation

`Generation.prepare` receives the selected input and a `contextChanged` flag.
The flag means an existing prefix was edited before retained exchanges; the
adapter must validate continuation compatibility before producing the request.
With an unchanged prefix it preserves provider continuation byte-for-byte in
the JSON representation. No provider-independent code parses thinking blocks.

An explicit native conversation continuation can select a different model or
settings while retaining the callable interface and observed exchanges. The
new execution receives the host's current grants. Its adapter prepares the
retained context with `contextChanged` before continuation is admitted; an
incompatible context leaves history unchanged. Old accepted requests and
outcomes retain their original models, and opening the conversation does not
invoke the replacement model.

Anthropic documents that client-side edits can invalidate subsequent thinking
blocks. [Preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)
The initial Anthropic adapter rejects an edit that retains thinking or redacted
thinking from the previous prefix. The OpenRouter adapter conservatively
rejects retained nonempty reasoning or reasoning-details fields under a changed
prefix. Clearing the entire completed window avoids replaying those blocks.
These are conservative adapter limits, not claims that every model rejects
every such edit. No silent stripping or provider retry is used.

## Usage-triggered compaction

The first automatic policy uses the last recorded model response's `usage`.
There is no token-count Tool, preliminary API request or local tokenizer.
OpenRouter names the counters `prompt_tokens`, `completion_tokens` and
`total_tokens`. [Usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting)
Anthropic separates `input_tokens`, `output_tokens`, `cache_creation_input_tokens`
and `cache_read_input_tokens`. The cached buckets are part of the full input.
[Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
These primary sources were checked on 2026-09-25.

Each generation adapter supplies `usage.total_tokens` as the sum of the relevant
input and output counters and preserves other usage fields. Anthropic includes
its separate cache buckets; OpenRouter's prompt count already includes them.
Missing or invalid counters yield an unknown total, not zero. Provider details
remain in adapters; routines read only the common total.

```yaml
context:
  max_tokens: 120000
  keep_turns: 2
  summary: summarize
```

This is program policy in a routine's frontmatter. It cannot coexist with a
code-supplied context selector. Without it, the existing selection contract
continues. It applies only to generation. `summary` names a separately declared
generation routine accepting and returning default text, without tools or its
own context policy. That routine chooses its own model and settings.
Omitting `summary` explicitly selects omission with the existing omission notice.

After a whole tool exchange completes, a last-response total at or above
`max_tokens` triggers reduction of the prefix before the last `keep_turns`
complete exchanges. It uses the last request's total, not cumulative spending.
With no usage or no removable prefix, normal generation continues. A final model
answer publishes or completes immediately and does not trigger an unnecessary
summary. A conversation's next input can trigger compaction before its next
generation; idle waiting makes no model request.

The threshold is a program policy, not a hard context limit or an estimate of
the next request. Choose headroom below the model window. The first prompt and
new tool results have not been counted by this observation; a large file can
still exceed the provider limit. This first version does not predict additions,
silently truncate data, or retry a rejected generation after the fact.

When configured, the summary routine receives the original task/instructions,
the prior summary and only the newly excluded completed exchanges, with call
identities and results. Its normal child return supplies the new summary. The
parent commits the selection together with the next prepared model request.
A failed, empty or cancelled summary stops the parent. There is at most one
summary call between primary generations; no hidden retries or recursive chunk
summarization. A summary request must itself fit its selected model.

Original exchanges stay in History. Summary provenance is the recorded child
call, its arguments and its result, not a new authority source. Summary permission
and its model permission are explicit composition dependencies; the summary is
not offered to the main model as a tool unless separately listed there.
Reopening an accepted summary consumes it once. A committed continuation uses
its saved request. An interrupted summary inference stays uncertain under
ordinary call rules; it is never repeated to guess its result.

## Verification

On 2026-09-25, `npm run check` passed all 160 tests and the dependency checks.
The compaction witnesses cover incremental summaries, retained exchanges,
pending tool batches, unknown usage, permissions, empty or failed summaries,
cancellation and reopening before continuation dispatch. In an isolated copy,
changing summary input to include already summarized exchanges made the
incremental-summary witness fail. Its output is retained at
`/tmp/berry-context-mutation-e0vhxufl/mutation.txt`.

The paid Haiku workspace case passed with `keep_turns: 2`: nine provider
requests, three summaries, process exit after an accepted summary, observed
failing and passing project tests, and an independent final file check.
Completed resume left history unchanged and made no provider request. Artifacts:
`/tmp/berry-context-live-jGhyCP/`.

An earlier test using `keep_turns: 0` failed: despite summaries describing the
read files and next steps, Haiku repeatedly reread the files until the request
allowance stopped it. That result is retained at
`/tmp/berry-context-live-0fNRgP/`. Retaining recent exchanges is the supplied
workspace policy; the successful case does not establish general summary
quality or reliable task completion with a summary alone.

## Remaining scope

Exact local tokenization for every provider, fit guarantees, arbitrary fragment
selection and parent-context inheritance remain later
work. Semantic quality of a supplied or generated summary needs application evals.
This mechanism cannot prevent a model from proposing an already completed
action after relevant evidence was omitted; recorded call identity and current
admission still govern each new proposal.
