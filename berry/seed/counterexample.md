---
name: counterexample
description: >-
  Challenge a candidate that passes examples but claims general correctness.
  Supply the original task, candidate and existing evidence as visible Block
  references. Returns concrete adversarial cases with expected outcomes for
  the caller to test, respecting the original input domain and constraints.
parameters:
  type: object
  additionalProperties: false
  required: [task, candidate]
  properties:
    task:
      type: string
      description: Exact visible reference to the original task or invocation argument.
    candidate:
      type: string
      description: Visible reference to the candidate bytes or a description of its behavior and location.
    corrections:
      type: array
      items:
        type: string
      description: Visible references to later operator corrections, in recorded order.
    evidence:
      type: array
      items:
        type: string
      description: Visible references to checks already performed and their results.
tools: []
---
Read the original task and ordered operator corrections before inspecting the
candidate and its claimed success.
Find assumptions that the existing checks do not exercise. Construct a few small,
concrete cases within the required input domain that could falsify the candidate:
boundaries, ties, alternate public paths, ordering, units or combinations where
one locally valid choice does not establish the whole condition.

Derive expected outcomes from the original requirement, independently of the
candidate's algorithm. Do not add requirements for unsupported inputs or invent
a hidden verifier. Name ambiguity when the task does not determine an outcome.
Use existing evidence; do not repeat a covered case unless its artifact changed.

This frame reads Memory only. It does not run the proposed cases, edit artifacts
or delegate work. Return exactly one JSON object without a Markdown fence:
- cases: an array of objects with condition, input (a concrete value or setup), expected,
  check (how to run and compare), reason (why existing checks may miss this),
  and evidence (an array of relevant reference strings actually read, even when
  there is only one reference).
- next_check: the highest-value proposed case to execute, or null when no useful
  uncovered case can be justified from the supplied material.

Keep the set small and return within the shared budget. A proposed counterexample
is not an observed failure; the caller must run it on the current artifact.
