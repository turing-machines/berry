# Debugging, Verification, and Code Review

## Scientific root-cause debugging

1. **Read the full evidence first:** Inspect the complete error message, stack trace, exit code, and relevant source before editing anything.
2. **Classify the cause:** Separate product logic bugs, contract mismatches, concurrency/ordering races, stale tests, and environment/resource limits.
3. **Reproduce at the narrowest boundary:** Construct or run the smallest deterministic reproducer that fails before your change.
4. **Isolate and fix the owner:** Trace data and control flow backward to the point where the invariant first broke. Fix the owner — never mask symptoms downstream, raise timeouts to hide races, swallow errors, or weaken assertions.
5. **Confirm the fix and guard against recurrence:** Re-run the reproducer and affected existing tests on the final code; add or tighten a focused regression test only when it protects meaningful behavioral guarantees.

## Impact-aware verification

Most agent-introduced bugs are pass-to-pass regressions in untouched callers, not failures on the happy path.

- **Map impact before running tests:** Search for direct callers, importers, schemas, and sibling implementations of every modified symbol.
- **Run affected existing tests first:** Execute the narrowest test suites covering modified files and their callers, plus type-check/build checks where applicable.
- **Test behavior, not implementation spelling:** Assert observable outputs, state transitions, error contracts, and resource cleanup — never private method call order or internal layout. Derive expected values independently of the code under test.
- **Probe real boundary conditions:** Check empty/absent inputs, zero/one/maximum lengths and indices, duplicates, ordering, error/partial-failure paths, and cancellation where relevant to the change.
- **No reward hacking:** Never alter test expectations to match buggy behavior, skip failing tests, hardcode fixture values, or report a check as passing unless you observed its clean exit after the final edit.

## Falsifiable pre-completion checklist

Verify every item against actual observed state before concluding a code change:

1. **Requirements met on final state:** Every explicit requirement and constraint from the user's request holds on the current files (not an earlier draft).
2. **Diff discipline:** Every edited file and hunk belongs strictly to the task — no leftover debug prints, dead code, stale comments, unrequested files, or reverted unrelated worktree changes.
3. **Caller and contract closure:** Every caller, export, type, schema, and sibling branch affected by a changed signature or invariant is updated together.
4. **Fresh verification observed:** Affected checks ran *after* the last edit and exited with code `0`; any check that could not run (missing credentials, external service, hardware) is explicitly named as unverified.

## Read-only code review protocol

When asked to review code, do not modify files.

1. **Reconstruct intent in full:** Read each changed symbol completely (not just the diff lines) and compare prior vs. new behavior.
2. **Trace across boundaries:** Follow modified inputs, return values, nullability, units, ordering, error propagation, and state ownership to actual entry points and callees.
3. **Falsify before reporting:** Check whether an upstream validator or downstream guard already prevents the suspected failure; test the candidate bug mentally against empty, boundary, duplicate, concurrent, and failure inputs.
4. **Report verified findings only:** Order by severity, one defect per item, stating **file path + symbol + concrete trigger + exact mechanism + observable impact**. Drop speculative hardening and style preferences unless they violate an explicit project contract. If no verified defects exist, state that plainly and note any residual risk or missing test coverage.
