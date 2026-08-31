# branch

Apply this implementation when accepted evidence determines which successor
obligations exist. When this Block is loaded, apply it in the current frame.
When it is selected as the system of a closed call, its argument is the
complete decision objective and its child head returns the chosen result to
the caller. This routine implements `workflow.md`; it adds no control-flow
node.

## Data

A branch is a finite relation from an observed value to newly justified
obligations. Each alternative declares its evidence predicate and successor
obligation records. The alternatives themselves are inert data; only the
observed predicate creates ready work.

## Expansion

1. Acquire or compute the discriminator once under an acceptance predicate.
2. Append the chosen derivation and the discriminator evidence that proves it.
   Do not append mutable `chosen` state: the proof determines the branch.
3. Emit only successors justified by the observation. If several become ready,
   compose `fanout.md`; if none do and the deliverable is not complete, report
   the concrete unmatched condition.
4. When alternatives are rival hypotheses that must be measured rather than
   mutually exclusive successors, they are not a branch. Run them with
   `fanout.md` and choose by a `fanin.md` judge.
