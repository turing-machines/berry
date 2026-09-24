# Control

Control is the heart of the machine: the center of the city that everything else
grows around. It does one thing. It decides what has become real. It commits,
delivers, gives every call exactly one fate, checks authority and limits, and
recovers from the record.

Control knows no model. A model call is a call to a component like any other.
Everything that interprets meaning stays outside control:

- context compilation and the window mechanism ([compile](../compile/LAWS.md));
- compaction policy;
- routing;
- completion judgment;
- memory;
- deciding when to speak.

## Admission to control

A mechanism belongs in control only when both tests hold:

1. It can be implemented completely and correctly without understanding content.
2. Moving it out would break a required guarantee.

If control has to grow as models improve, the boundary is in the wrong place.

## Concepts

| Concept | Meaning |
|---|---|
| **Session** | A line in the record. It has a head, a parent, an owner that takes its turns, grants, a budget, an inbox and open calls. A sub-agent is a child session. |
| **Message** | Anything that arrives: channel input, a cancellation, a host observation such as time. Control stamps the source; content cannot claim one. |
| **Turn** | The atomic commit: consumed messages become a new state plus outgoing calls and messages. |
| **Call** | An outgoing request made by a turn: a target component and an argument. Its identity is (turn, slot). |
| **Fate** | The single outcome of a call: `result`, `error`, `deadline`, `cancelled` or `unknown`. |
| **Grant** | What a session may call and see. Grants pass only by narrowing. |
| **Budget** | Money, time, steps and concurrency over the session tree. A child never exceeds its parent. |

## Record events

The record holds four kinds of event:

```
origin  (owner, argument, grants, budget, parent-call?)   a session is born
message (session, content, source)                         something arrived
turn    (session, consumed[], state, outgoing[], return?)  the only change
fate    (call, outcome)                                    the one outcome of a call
```

Everything else is either derived from these events or belongs to an owner's
state.

## Contracts

Everything around control attaches through one of two contracts.

```ts
// Takes the turns of a session: a code handler, a routine with a model
// (through compile), or an assembly controller.
interface Owner {
  ready(state, inbox): boolean
  turn(state, messages): { state, outgoing, return? }
}

// Answers a call: a model of any class, a tool, an outgoing channel,
// or a person behind a channel.
interface Executor {
  delivery: "at-least-once" | "at-most-once"
  effect: "read" | "reversible" | "irreversible"
  perform(call): fate
}
```

`Owner.turn` is deterministic. A model is never part of a turn; it is a call the
turn makes.

A routine is a piece of text, used in one of three ways, and all three are
ordinary calls ([format](../../routines/FORMAT.md)):

- **Called.** A call to a routine opens a child session with the routine as its
  system prompt. The child's final `return` becomes the fate of the parent's call.
  One mechanism covers sub-agents and tasks alike.
- **Started.** A call to the built-in `start` opens the same child session, but its
  fate is an immediate receipt naming the session. The child's `return` is later
  delivered to the caller's session as a message.
- **Loaded.** `load` is the plain read of the record: a call whose fate is the
  content at an address, whatever it is. Loading a routine is loading its address,
  so its text arrives in the current context.

## Laws

1. **Only a turn changes a session.** A turn is atomic across every head it
   touches: its own session, the recipients' inboxes, and fates.
2. **Commit first, then act.** Nothing leaves control before it is recorded.
3. **Every call has exactly one fate.** The first committed fate wins. Later ones
   are recorded as dead letters and are never delivered.
4. **Every call is bounded.** The bound is either a recorded deadline, which only
   narrows down the tree, or forced cancellation. When it expires, the fate is
   `deadline` or `unknown`.
5. **Admission belongs to control alone.** Control checks schemas, grants, budgets
   and the envelope. Content cannot grant itself authority.
6. **Grants and budgets only narrow** down the session tree. Budgets are counted
   when a call is dispatched, not when it is committed.
7. **Irreversible effects are dispatched only under an approval that covers
   them.** An approval is itself the fate of a call to a person or to a policy
   component.
8. **Recovery is not a mode.** Control always derives due work from the record, so
   recovery is the normal loop starting from an empty memory. In-memory alarms are
   never the truth. For an open call with nothing in flight:
   - an `at-least-once` executor is retried with the same key;
   - an `at-most-once` executor gets an honest `unknown`.
9. **Secrets never enter the record, a model's context or a sandbox.** Control
   injects them at dispatch, through a host port, into the adapter that needs
   them.
10. **Control knows no model, vendor, routine name or domain word, and never reads
    content.**
11. **There is one write path.** Turns, fates and deliveries are all written
    through the same atomic commit.
12. **Idleness is derived, never guessed.** A machine is idle when no session is
    ready and no call is in flight. Control exposes this to the host, which may
    park the machine and wake it on the next message. No traffic heuristic
    decides it.
13. **Checkpoint, fork and rollback need no new mechanism.**
    - Every head is already a checkpoint.
    - A fork is a new session born from a head.
    - A rollback is a new turn that restores an earlier state, so history is
      never erased.
14. **Guarantees stop at the boundary control can see.** A foreign harness hosted
    as a component is governed at its edge: the calls it makes through the
    machine, and the grants on what it can reach. What happens inside it is
    reported as best-effort and never claimed as a guarantee.

## Requirements on the record

- **One turn touches several heads atomically.** The record therefore provides
  named heads, a transaction over several of them at once, and a watch on
  changes.
- **The idempotency key is the call's identity.** An executor's retry after a
  crash is keyed by (turn, slot), so a repeated dispatch never becomes a new
  effect.
