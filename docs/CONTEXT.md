# Context selection and compilation

The execution owns pending work. A context is a selected view of completed
information supplied to a model. Changing that view does not change execution
identity, permissions, calls, child executions, or original history.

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

The native composition implementation is now `routine-v3`. Older unfinished
routine bindings are not migrated or interpreted by a fallback reader. Their
history remains inspectable; starting a new execution uses the new state shape.

For example, after an application has obtained an authoritative answer from a
child, its policy can select `start: context.turns.length` and supply that answer
as a summary. A program that needs exact recent evidence can retain a suffix.
The policy receives only this execution's completed exchanges and prior
selection. It cannot grant rights or consume pending results. No policy is
installed by default; native Markdown alone keeps all context. The first host
API also accepts these explicitly composed policies. This is not a new
frontmatter workflow language.

Selection runs before generation, initially and after every requested tool in
the current exchange has a committed result. It never runs in the middle of a
tool batch or while a child is pending. Invalid selection fails the execution
before the next provider dispatch. There is no automatic retry or fallback.
Model-generated summaries must arrive through recorded calls; a policy cannot
perform inference or other IO inside a deterministic step.

## Record and recovery

The routine state records completed exchanges, selection, pending exchange,
and pinned composition. The selected provider request is committed in the same
step that records the selection. Reopening dispatches the recorded request;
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

Anthropic documents that client-side edits can invalidate subsequent thinking
blocks. [Preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)
The initial Anthropic adapter rejects an edit that retains thinking or redacted
thinking from the previous prefix. The OpenRouter adapter conservatively
rejects retained nonempty reasoning or reasoning-details fields under a changed
prefix. Clearing the entire completed window avoids replaying those blocks.
These are conservative adapter limits, not claims that every model rejects
every such edit. No silent stripping or provider retry is used.

## Remaining scope

Automatic summarization, token counting and fit guarantees, arbitrary fragment
selection, parent-context inheritance, and native media/stream context are
later work. Semantic quality of a supplied summary needs application evals.
This mechanism cannot prevent a model from proposing an already completed
action after relevant evidence was omitted; recorded call identity and current
admission still govern each new proposal.
