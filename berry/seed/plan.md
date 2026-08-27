# plan

Use this discipline when a request has several independently verifiable
obligations, real dependency depth, uncertain discovery, or more work than the
current window can safely retain. The operator request is the specification;
planning derives work from it and never replaces it.

This teaching may be composed in either existing form:

- For planning inside the current work, load it together with every other
  applicable teaching before the first outside operation. For example, work
  that changes files and must pass an observable check starts with one call:

  ```text
  load { "from": ["plan.md", "computer.md", "verified-work.md"] }
  ```

- Use a closed composition only when the complete task can run independently
  and one returned deliverable is sufficient for everything the caller will do
  next:

  ```text
  call {
    "system": "plan.md",
    "base": "head",
    "input": "Implement the requested artifact, verify every stated constraint, and return the complete accepted artifact."
  }
  ```

  The child executes the task, not merely a planning phase. Its call-free final
  Block is the returned deliverable. Do not load `plan.md` first merely to make
  this call, and do not wrap the whole current task when no caller continuation
  needs an independent returned value.

## 1. Derive the finite work relation

Derive a finite obligation set from the request's meaning. Give each obligation
a stable semantic identity, its own acceptance condition, a complete brief, and
the exact artifact or evidence it must produce. Add a prerequisite edge only
when one obligation consumes another's accepted result. Preserve order only
when the request or a real dependency makes order meaningful.

Derive the ready frontier from the standing obligations: it contains every
unresolved obligation whose prerequisites have accepted results. Recompute it
from retained records after every observation; never choose the next operation
from recollection, an earlier plan, or the fact that something was attempted.
Start independent ready obligations in the same completion when their external
effects cannot conflict.

## 2. Store the first planning checkpoint

Before a long trajectory expands, store each obligation as its own inert Block
and one INDEX Tree that names them. The Tree is a planning checkpoint, not a
new state type. A two-obligation example is one `store` call:

```text
store {
  "blocks": [
    {
      "content": [
        { "kind": "text", "text": "Implement: produce the complete requested artifact. Acceptance: the artifact exists in the requested location and format." }
      ]
    },
    {
      "content": [
        { "kind": "text", "text": "Verify: observe the complete artifact through the request's acceptance test. Prerequisite: implement." }
      ]
    },
    {
      "content": [
        { "kind": "json", "value": { "tree": ["obligation.implement", "obligation.verify"] } },
        { "kind": "block", "block": 0 },
        { "kind": "block", "block": 1 }
      ]
    }
  ]
}
```

Integer operands point only to earlier drafts in this same call. For an actual
task, use semantic ids and complete briefs derived from that task. When a
checkpoint must retain the operator request, an earlier accepted artifact, or
evidence already in memory, use its exact visible designation as the matching
block operand; never copy an address-shaped example, guess one, or substitute a
prose summary for the value.

The successful `store` result exposes the new Tree root. That root does not
exist as an operand until the result is committed. Let `C` below mean the exact
visible Tree-root designation shown in that result; `C` is a metavariable and
is never sent literally. On the following turn, substitute that designation
and verify it before relying on it:

```text
load { "from": [C] }
```

Check that every Tree label is bound to the intended Block. A malformed,
incomplete, or mismatched Tree is not a checkpoint and must not be used for a
cut.

## 3. Advance the ready frontier

Use an outside tool directly when the operation belongs to the current work.
Use `call` for one ready obligation only when all of these are true:

1. its input is complete now;
2. its acceptance condition is finite;
3. its returned final Block is sufficient for the parent continuation;
4. concurrent outside effects cannot conflict with sibling work.

Choose the most specific routine. A bounded implementation-and-test obligation
may use:

```text
call {
  "system": "verified-work.md",
  "base": "head",
  "input": "Create the complete requested candidate. Run the stated acceptance test. Repair only observed defects. Return the accepted artifact itself."
}
```

Current factual discovery may use `research.md`; mutable files and processes
remain governed by `computer.md`. Separate independent child calls belong in
the same completion. Their recorded call-slot order is the association between
briefs and returned values; completion timing and prose similarity are not.

The exact final Block returned by a successful child is the candidate result
for that obligation. Do not ask the child to store a second copy, recover an
address from its prose, or replay its trace in the parent. A failed call,
attempt, progress report, or plausible-looking candidate is not an accepted
result.

## 4. Commit accepted results, not attempts

Validate every candidate against the acceptance condition of the obligation
that produced it. Then append a new full INDEX Tree. Retain every
`obligation.<id>` binding. Add `result.<id>` only for an accepted result, and
bind it to that exact returned artifact or evidence. If a complete candidate is
rejected but must survive a repair, retain it under `candidate.<id>` and retain
the concrete observed defect under `defect.<id>`; neither is a result.

The checkpoint is a full immutable index, never a delta. For example, after
`implement` is accepted, its labels are conceptually:

```text
obligation.implement -> original implement brief
obligation.verify    -> original verify brief
result.implement     -> exact accepted artifact
```

Write those bindings with one ordinary `store` DAG exactly as in section 2:
existing values use their exact visible designations, any new inert notes are
earlier drafts, and the final Tree manifest and block parts use the same pair
order. Do not omit older bindings. The unresolved set is derived as:

```text
domain(obligation.*) minus domain(result.*)
```

An accepted-result function is valid only when each `result.<id>` was produced
for the matching `obligation.<id>`, distinct obligations do not accidentally
share one result, and every prerequisite named by the obligation is accepted.

## 5. Cut the settled prefix with set_base

Do not call `set_base` merely because the trajectory is long. Cut only when
settled history occupies window needed by remaining work and the continuation
is derivable from the checkpoint closure plus future observations. Under an
explicit external budget that balance shifts: cut at every settled milestone
that meets this condition — smaller windows are faster turns, and cuts buy
more of them.

The exact sequence is:

1. `store` the new full INDEX Tree.
2. On the next turn, `load` its returned root and verify every binding.
3. On a later turn, move to that same exact root:

   ```text
   set_base { "address": C }
   ```

4. The move result returns the checkpoint as a typed value. On the next turn,
   restore the planning aperture:

   ```text
   load { "from": [C] }
   ```

5. Derive unresolved ids and the ready frontier from the loaded Tree. Continue
   with section 3.

Here `C` still denotes the concrete checkpoint value returned through the move;
it is not the letter `C`. `set_base` interprets no summary and completes no
obligation. A checkpoint is retained continuation state, not permission to
return. `compact.md` remains the canonical reference for constructing and
verifying a general graph-closed cut.

## 6. Converge and return

Every operation needs a stopping rule derived from an acceptance condition. Do
not repeat an operation with the same inputs when no new evidence can change
its verdict. Repair a failed candidate only when a concrete observed defect
determines the smallest relevant change. Preserve the last complete candidate
across failed experiments. When further work cannot improve a supported answer
within the request's bounds, retain the observed failure and return a precise
qualification instead of opening an unbounded loop.

Finish only when:

```text
domain(result.*) = domain(obligation.*)
AND every result satisfies its matching acceptance condition
AND every prerequisite relation is satisfied
AND the combined result satisfies the operator request
```

Verify this from the loaded checkpoint and the artifacts it names, not from
counts, confidence, or a completion claim. Return the complete requested
deliverable as the final answer: it is call-free and uses the requested language
and format. Never return the plan, checkpoint, progress report, shortened
placeholder, or an address pointer in place of the deliverable.
