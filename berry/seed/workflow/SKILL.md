---
name: workflow
description: Derive and drive a finite obligation graph — fanout, fanin, pipeline, branch, iteration — to one accepted deliverable. Call with the complete objective and a steps budget for the whole run; returns the deliverable.
---

# workflow

This is the shared contract for the workflow routine library, and this Tree
is a skill. When this Block is loaded, apply the contract to the current
work in the current frame. When this entry is selected as the system of a
closed call — `call { "system": "workflow/SKILL.md", "argument": "<the
complete objective>", "steps": <budget for the whole run> }` — it runs as
the child's system in a window that binds the sections beside it —
`fanout.md`, `fanin.md`, `pipeline.md`, `branch.md`, `iteration.md` — with
the seed's own routines and nothing of the caller, and the child head
returns to the caller. Apply it when a requested deliverable needs a
dependency graph whose later obligations, shape, or width may be discovered
only from earlier results. In both forms the visible record above is this
machine's established work: continue from it and re-derive nothing it
already shows.

The sections are concrete implementations of this contract and compose the
three instructions. This contract adds no workflow object,
scheduler, task status, mutable queue, join node, or transition mechanism.
Load only the sections whose shapes the current evidence requires; a
section is loaded into this frame by its label, and a nested workflow is
another `call` of this skill.

## Interface

An obligation is the mathematical record
`O = (name, objective, acceptedWhen, after)`: a stable semantic identity, a
complete objective, its acceptance predicate, and the set of true prerequisite
identities. The workflow is a finite current relation over obligations plus a
deliverable predicate. Receipts, returned values, observations, and proofs are
its execution evidence; no parallel status record exists.

On every wake derive:

```text
Accepted(o) = acceptance evidence for o stands
InFlight(o) = a receipt for o stands and its frame has no return
Ready(o)    = all after(o) are Accepted and not Accepted(o) and not InFlight(o)
Complete    = the deliverable predicate follows from accepted results
```

These are queries over the standing graph. Never append `pending`, `running`,
`done`, counters, or a second queue when the evidence determines them.

## Laws

1. State the deliverable predicate and a finite stop boundary before the first
   outside operation. Completion, a concrete proof of impossibility, or an
   explicit operator or machine limit terminates the workflow; polling and
   retrying are never unbounded.
2. Derive the smallest finite obligation graph justified now. Do not predict
   stages that depend on unobserved facts and do not choose worker count in
   advance. The derivation already stands as an ordinary lineage Block; store
   no second plan. Use `store` only when it needs an addressable value or a
   graph-closed checkpoint.
3. Select the concrete sibling routines matching the current graph shape.
   Their instruction examples are expansions of this interface, not extra
   semantics. Independent shapes compose in one completion where lawful.
4. Validate each observation against the relevant acceptance predicate. A
   broken, empty, or rejected result yields one concrete unsatisfied condition
   and therefore a narrowed repair obligation. Never repeat the same attempt
   under the same evidence or relaunch an in-flight receipt.
5. Let accepted results reveal later structure. When evidence creates,
   removes, splits, or changes an obligation, append only the new derivation
   and the proof that justifies it, linked to the prior derivation, then
   recompute. Every derivation is finite although final width and depth may
   have been unknown at launch.
6. A nested adaptive subproblem may select this routine as a closed system
   only when its argument is complete and its one final value is sufficient
   for every caller dependency. Its internal graph then returns as one value.
7. When settled history crowds the window, use `compact.md` to make one
   graph-closed index reaching the objective, current derivation, accepted
   results, unresolved conditions, and required evidence. The checkpoint is
   an index the next turn loads, never workflow state.
8. Finish in the first completion where `Complete` holds. Return the complete
   requested deliverable as the final words — in a closed call this final
   Block is the value delivered to the caller — never a plan, progress report,
   status table, or pointer.

The minimal library basis is: `fanout.md` for independent ready obligations,
`fanin.md` for predicates over several results, `pipeline.md` for true serial
dependencies, `branch.md` for evidence-selected successors, and `iteration.md`
for a bounded recurrence. Map/reduce is fanout plus fanin; a judge is fanin;
hierarchy is a closed workflow obligation; races and quorums are fanin
predicates. Those names therefore need no additional routines.
