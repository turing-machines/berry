# Test design and maintenance

Use the [current product scope](../AGENTS.md#current-product-and-stage-scope) for every test inventory and scenario.

Apply the project-wide [KISS and YAGNI rule](../AGENTS.md#architecture-and-implementation)
to test code and fixtures as well as implementation.

This file owns test design, addition and removal across Berry: every language,
colocated tests, script checks, evaluation fixtures and scenarios, and Cloud.
Other instructions link here instead of restating this policy. Each repository sets its own commands and required gates. See [Berry verification](../AGENTS.md#focused-verification). The [iteration skill](../.agents/skills/development-iteration/SKILL.md)
owns selection, integration and reuse; [the harness](../evals/README.md) owns
scenario execution. Claims of readiness follow its current
[end-to-end completion rule](../.agents/skills/development-iteration/SKILL.md#end-to-end-completion).
Do not copy those workflows here.

## A test must earn its maintenance

- Before adding a test, identify a plausible, consequential failure in required
  product behavior and a gap in existing evidence. If either is missing, add no
  test. A changed line, new helper, deleted test or fixed bug does not by itself
  require another test or file. Existing coverage and inspection can suffice
  for a trivial, reversible change; required verification still applies.
- Prefer protection of essential journeys, authority, data integrity, accepted
  effects and recovery. Explain the concrete gap when needed in the change,
  not in a new test ledger, scoring system or mandatory template.
- Test count and coverage percentage are neither growth nor deletion targets.
  Keep tests for failures they can detect today. A historical regression is not
  permanent: retire it when its behavior disappears or a surviving test covers
  the same risk. Low-value tests may be deleted without replacements.

## One behavior, one primary witness

- Find the behavior's owner and inspect its existing tests. Extend
  the smallest relevant witness. A regression case must distinguish the defect
  from correct behavior. Do not split one assertion set into many tests to make
  a count grow, or merge unrelated risks just to make it shrink.
- Do not keep a test merely to repeat a constant table, assignment, getter,
  pass-through wrapper, language feature or vendor behavior. Require a meaningful
  Berry decision or failure. Remove change-detector snapshots and obsolete-name
  inventories instead of updating them whenever the implementation changes.
  Cosmetic inventories, copied metadata, documentation snippets and checks
  already enforced by types or the architecture checker need no parallel tests
  unless they protect a distinct product contract.
- Keep one primary test for a rule at the cheapest boundary that can falsify it.
  Integration tests cover wiring, authority and lifetime across real owners;
  packaged journeys cover essential user paths and packaging. They need not
  repeat every lower-level input permutation. Similar-looking tests at different
  boundaries are not duplicates when they catch different failures.
- Delete a duplicate only after inspecting the surviving witness's inputs,
  assertions and boundary. Preserve distinct failure modes, durable effects,
  cancellation, recovery and authorization. Simplicity alone does not make an
  authority or persistence check dispensable. Remove superseded behavior and its
  tests together; do not preserve compatibility tests for unsupported old forms.
  Delete stale suite entries, imports and exclusive fixtures in the same change.
  Never delete a failing test merely to make a required gate pass.
- Assert observable results and meaningful invariants, not private call order,
  source spelling, incidental text, timestamps or snapshots of whole objects.
  Exact bytes, ordering and effect counts belong in assertions when they are the
  contract. Static architecture rules belong to the maintained architecture check.
- Expected results must be independent of the algorithm under test. A fixture
  that returns the asserted answer proves nothing about that algorithm. Use real
  small collaborators where practical and controlled peers at external boundaries.

## Pay only for the evidence needed

- Use the smallest fixture that crosses the relevant boundary: empty, one,
  limit, limit plus one, or a second independent owner. A paging test needs a
  page boundary, not thousands of repeated operations. Keep measured scale and
  throughput workloads in the existing explicit stress/performance scenarios.
- Wait for observable readiness or a controlled promise; use the existing clock
  for time policy. Wall-clock sleeps are for real time/transport contracts only,
  with cancellation and a terminal bound. Fix unstable synchronization at its
  owner; retries and larger deadlines do not establish correctness.
  Pending fixtures must release on cancellation; exhausted scripted peers must
  terminate or fail explicitly, never spin in an unbounded immediate retry.
- Share setup only when it represents the same contract and removes drift. Keep
  format-specific inputs and assertions visible at the call site. Use a small
  table for input variants with the same setup and assertion shape. Do not build
  a generic test framework, global mutable fixture or giant sequential journey.
- Keep unrelated dependency closures in separate files; importing a heavyweight
  fixture just for a constant makes startup and affected selection more expensive.
  Reuse an immutable prepared artifact within a test when setup is not its subject;
  keep state, identities and cleanup isolated between independent tests.
- Inspect retained TAP durations and failure receipts before optimizing. Separate
  setup, execution, static checks and resource waits. Measure comparable inputs
  before claiming a speedup; fewer lines or tests alone prove no latency gain.

## Research basis

Checked 2026-10-29: [Google's maintainable unit tests](https://abseil.io/resources/swe-book/html/ch12.html),
[test doubles](https://abseil.io/resources/swe-book/html/ch13.html) and
[larger-test fidelity](https://abseil.io/resources/swe-book/html/ch14.html);
[Chromium's flaky-test guidance](https://www.chromium.org/developers/testing/fixing-flaky-tests/fixing_flaky_unittests/);
[LLVM's focused regression tests](https://llvm.org/docs/TestingGuide.html);
[Bazel's test isolation contract](https://bazel.build/reference/test-encyclopedia).
[Meta's predictive selection](https://engineering.fb.com/2018/11/21/developer-tools/predictive-test-selection/)
depends on historical outcomes and accepts a statistical tradeoff. Berry keeps its
existing dependency selector and explicit broader qualification; an ML selector,
new runner, distributed cache or migration needs measured justification.
