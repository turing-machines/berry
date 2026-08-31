# iteration

Apply this implementation when the next obligation is a recurrence over the
last accepted candidate. When this Block is loaded, apply it in the current
frame. When it is selected as the system of a closed call, its argument states
the complete recurrence, acceptance predicate, and bound; its child head
returns the accepted candidate or the terminal diagnostic to the caller. This
routine implements `workflow.md`; it adds no loop instruction or mutable
counter.

## Data

An iteration is `(candidate, observe, improve, rank, bound)`. `observe` is the
acceptance predicate, `improve` maps one concrete rejection to the next
candidate, `rank` proves progress, and `bound` is a finite attempt, cost, step,
or time limit. Attempts and observations already stand in primary-lineage
order; their count is derived, not stored separately.

## Expansion

1. Observe the standing complete candidate. If accepted, finish immediately.
2. Otherwise turn the rejection into one concrete unsatisfied condition.
   Launch or perform the smallest improvement causally derived from it:

   ```text
   call { "system": "computer.md", "base": "base", "argument": "Improve the standing candidate at <exact visible address> only for <observed defect>. Run <acceptance observation>. Return the complete candidate and evidence." }
   ```

3. Accept the next candidate only when it preserves completeness and advances
   the declared rank or resolves the named defect. Never repeat the same
   candidate under the same observation.
4. Recompute acceptance after every return. Stop at acceptance, impossibility,
   or the bound. A bound exhaustion returns the last complete candidate plus
   the unsatisfied condition; it never silently opens another iteration.
