# Runner

The runner is the heart of the machine: the center of the city that everything
else grows around. It runs the loop and decides what has become real. It commits,
delivers, gives every call exactly one result, checks authority and limits, and
recovers from the history.

The canon names this part so. Google ADK's Runner "Manages the overall Event
Loop… coordinates with Services to process and commit event actions", and the
OpenAI Agents SDK runs agents "via the Runner class". The runtime is larger: it
is the whole machine, with the history, compilation and components around the
runner.

The runner knows no model. A model call is a call to a component like any other.
Everything that interprets meaning stays outside the runner:

- context compilation and the window mechanism ([compile](../compile/LAWS.md));
- compaction rules;
- routing;
- completion judgment;
- memory;
- deciding when to speak.

## Admission to the runner

A mechanism belongs in the runner only when both tests hold:

1. It can be implemented completely and correctly without understanding content.
2. Moving it out would break a required guarantee.

If the runner has to grow as models improve, the boundary is in the wrong place.

## Concepts

| Concept | Meaning |
|---|---|
| **Session** | A line in the history. It has a head, a parent, a policy that takes its steps, permissions, a budget, an inbox and open calls. A sub-agent is a child session. |
| **Policy** | What decides the next step of a session: code, or a routine running on the model its frontmatter selects. |
| **Message** | Anything that arrives: channel input, a stop, a child session's ending. The runner stamps the source; the sources `runner:…` and `session:…` are its own, so content can never claim one. |
| **Step** | The atomic commit: consumed messages become a new state plus outgoing calls and messages. |
| **Call** | An outgoing request made by a step: a target component and an argument. Its identity is (step, slot). |
| **Result** | The single result of a call, with its status: `completed`, `failed`, `cancelled`, `timed_out` or `unknown`. The canon names it so: OpenAI `function_call_output`, MCP `CallToolResult`, Anthropic `tool_result`. |
| **Permissions** | What a session may call: its allowed tools and models, and the destructive ones already approved. Permissions pass only by narrowing. |
| **Budget** | Money, time, steps and concurrency over the session tree. A child never exceeds its parent. |

## History events

The history holds four kinds of event:

```
origin  (policy, argument, permissions, budget, deadline?, parent-call?)    a session is born
message (session, previous, content, source)                               something arrived
step    (session, previous, state?, outgoing[], return?, open[], spent)    the only change
result  (session, previous, call, status, value?, usage, late)             the one result of a call
```

A session is a line of these events. Its id is the address of its origin, each
later event names the one before it, and the head `session/<id>` points at the
latest. A step consumes every arrival since the session's previous step. It
records the calls of earlier steps still open and the session's spending, so a
session is derived from its latest step and the arrivals after it, never by
walking its whole line. A result lands on the caller's line; a `late` result
is a dead letter.

Everything else is either derived from these events or belongs to a policy's
state.

## Interfaces

Everything around the runner attaches through one of two interfaces.

```ts
// Decides the next step of a session: code, a routine on the model its
// frontmatter selects (through compile), or an assembly controller. The input
// is the session, its argument, its state, its latest step, its inbox and its
// open calls. A step returns a decision, never an act.
interface Policy {
  ready(input): boolean
  step(input): { state?, blocks?, outgoing?, return? }
}

// Answers a call: a model of any class, a tool, an outgoing channel, or a
// person behind a channel. Its effects are declared under the names MCP gives
// its tool annotations; the machine's own side declares them, so they are facts.
interface Handler {
  readOnly: boolean
  destructive: boolean
  idempotent: boolean
  handle(call): Promise<{ status, value?, blocks?, usage? }>
}
```

The runner asks `ready` whenever something has arrived, and runs `step` when it
says yes. A `Policy` is deterministic. A model is never part of a step; it is a
call the step makes, performed by its handler after the step is committed, and
its result arrives in a later step. An outgoing call carries a relative timeout,
and the runner records the absolute deadline it admits. The assembly resolves
each call target to a handler, or to a policy together with the part of the
caller's permissions it wants.

A routine is a piece of text, used in one of three ways, and all three are
ordinary calls ([format](../../routines/FORMAT.md)):

- **Called.** A call to a routine opens a child session with the routine as its
  system prompt. The child's final `return` becomes the result of the parent's call.
  One mechanism covers sub-agents and tasks alike.
- **Started.** A call marked `start` opens the same child session, but its result
  is at once the child's origin, which names the session. The child's ending is
  later delivered to the caller's session as a message from the child's source.
  A model sees `start` as a built-in tool; the routine's policy turns it into
  this mark.
- **Loaded.** `load` is the plain read of the history: a call whose result is the
  content at an address, whatever it is. Loading a routine is loading its address,
  so its text arrives in the current context.

## Laws

1. **Only a step changes a session.** A step is atomic across every head it
   touches: its own session, the recipients' inboxes, and results.
2. **Commit first, then act.** Nothing leaves the runner before it is recorded.
3. **Every call has exactly one result.** The first committed result wins. Later ones
   are recorded as dead letters and are never delivered.
4. **Every call is bounded.** The bound is either a recorded deadline, which only
   narrows down the tree, or forced cancellation. When it expires, the status is
   `timed_out` or `unknown`. A call's deadline is also the deadline of the child
   session that answers it.
5. **Admission belongs to the runner alone.** The runner checks schemas,
   permissions, budgets and the envelope. Content cannot give itself authority.
6. **Permissions and budgets only narrow** down the session tree. A call is admitted
   only while its session and every session above it has budget left. A budget
   is charged one call at admission, plus the usage the call's result reports.
7. **Destructive calls are dispatched only under an approval that covers them.**
   An approval is held in the session's permissions, so it only narrows and
   content can never give one.
8. **Recovery is not a mode.** The runner always derives due work from the history,
   so recovery is the normal loop starting from an empty memory. In-memory alarms
   are never the truth. For an open call with nothing in flight:
   - a read-only or idempotent handler is performed again with the same key;
   - any other gets an honest `unknown`.
9. **Secrets never enter the history, a model's context or a sandbox.** They
   reach the adapters that need them when the assembly is composed; the runner
   never holds them.
10. **The runner knows no model, vendor, routine name or domain word, and never
    reads content.**
11. **There is one write path.** Steps, results and deliveries are all written
    through the same atomic commit.
12. **Idleness is derived, never guessed.** A machine is idle when no session is
    ready and no call is in flight. The runner exposes this and its next deadline,
    so whoever runs the machine may park it and wake it on the next message or
    deadline. No traffic heuristic decides it. A policy is offered a step at
    birth and afterwards only when something has arrived, so no policy can spin.
13. **Checkpoint, fork and rollback need no new mechanism.**
    - Every head is already a checkpoint.
    - A fork is a new session born from a head.
    - A rollback is a new step that restores an earlier state, so history is
      never erased.
14. **Guarantees stop at the boundary the runner can see.** A foreign harness
    hosted as a component is governed at its edge: the calls it makes through the
    machine, and the permissions on what it can reach. What happens inside it is
    reported as best-effort and never claimed as a guarantee.
15. **A session ends once.** It ends when a step returns, when it is stopped,
    when its deadline passes, when its policy fails or answers malformed, or when
    the call it answers is cut. Its open calls are cut, and its caller hears the
    ending: as the result of an awaited call, or as a message for a started one.

## Requirements on the history

- **One step touches several heads atomically.** The history therefore provides
  named heads, a transaction over several of them at once, and a watch on
  changes.
- **The idempotency key is the call's identity.** A handler's retry after a
  crash is keyed by (step, slot), so a repeated dispatch never becomes a new
  effect.

## Not built yet

- Asking for an approval during a session, as the result of a call to a person or
  to a routine that decides.
- Concurrency limits in budgets.
- Calls answered later from outside the running process, such as a person
  behind a channel, which should not count as in flight.
- Retrying an idempotent handler that fails while the machine runs. Today a
  failing handler gets `failed` when it is read-only, and `unknown` otherwise.
- Pruning the heads of ended sessions. Every session keeps its head, so opening
  reads one head for each session ever born.
