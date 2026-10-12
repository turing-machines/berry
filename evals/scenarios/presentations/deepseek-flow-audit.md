# DeepSeek presentation trial: complete trajectory audit

Trial: `/tmp/berry-eval-8RRZXE/trials/001`, 2026-10-02. The original trial,
candidate workspace and sealed evidence are unchanged. This audit covers the
complete History, including completed operations, unsuccessful checks and the
external application journey, not just the terminal exception.

## Observed result

| Measure | Observed |
| --- | --- |
| Elapsed | 32 minutes 31 seconds |
| Retained History | 64,518,967 bytes; 7,849 events; 102 executions |
| Calls | 930: 922 completed, eight failed |
| Generation | 204 calls, DeepSeek V4.1 Flash; no provider failure |
| Classification | 35 completed Jev calls; six additional reviews refused before inference |
| Reported usage | 14,734,835 input, 488,609 output, 318,504 reasoning tokens; reasoning is not added to output |
| Builder stages | Nine plans, nine implementation reports, 25 observations, 41 review calls |
| Builds | Three different content roots; no repeated identical build |
| Final builder result | `done: false`, blocked on `B-create-accepted` |
| Independent product result | Failed Undo; all seven journey actions ran |

The authored application, Lumen Slides, had a rendered interface. The external
journey created an eight-slide deck, edited it manually and through its native
agent, exported it, tried Undo/Redo, reloaded, restarted the isolated host and
performed another selected edit. Eight exported documents remain retained.
Independent comparison of those documents confirms that Redo, reload and restart
retained the edited document, and the post-restart edit preserved other slides.
These observations do not override either failed required grade.

Undo restored the state before the manual edit while leaving the later AI edit
in place. The retained `program/public/app.js` records manual changes in its
history but omits AI revisions. This is an application mutation/history defect,
not a machine replay failure. The historical candidate has not been patched.

## Root causes and repairs

| Boundary | Evidence and cause | Repair |
| --- | --- | --- |
| Builder coordination | After capacity replanning, the coordinator required every future component before reusing the first stage. An unbuilt exporter repeatedly sent C1 back to implementation. | Availability checks follow the current change and its transitive dependencies. Record completed implementation identities separately from acceptance; later unchanged ready stages return to verification after replanning. Changed contracts/candidates invalidate reuse. |
| Stage capabilities | C1 was instructed to capture a program directory, but its routine did not offer `computer.retain_directory`. The focused assembly also omitted its grant. | Offer directory import/export to implementation and grant them in the focused assembly. Both shipped assembly closures are checked. |
| Observation capabilities | Plans assigned service stop/start to the verifier without offering those Tools. A replacement also has a new service identity. | Offer lifecycle Tools. An observer may report the complete replacement service set; validate current candidate bindings before adopting it. The new identity invalidates old runtime acceptance. Invalid replacement reports remain retained and cannot certify another revision. |
| Platform evidence | Owned-child inspection deliberately hid file reads, writes, builds and nested inspection by Tool name. Some reviews received only a completed status where the actual read was the evidence. | Owned-child and prepared-invocation inspection expose the same complete non-inference call evidence and media projection. `evidence: false` now works on both paths. Original History remains exact. |
| Observation retention | A malformed call citation prevented the report from entering reusable observations. Repair could not cite the effect already performed. | Retain reports and real calls even when references are invalid; diagnostics explain `calls[].id`. A corrected report can reuse that exact call without repeating the effect. Unknown references remain refused. |
| Review preparation | Runtime material repeated the same prepared composition and ownership/dependency descriptions for components sharing a root. | Supply one prepared runtime contract per root; complete component contracts and artifact ownership remain in the existing subject. Full source material is unchanged. |
| Test policy | A derived prohibition on creating another test record blocked observing a changed revision after navigation cleared the live network log. | Distinguish a fresh isolated test from replaying pending or uncertain work. Reuse retained observations when applicable; otherwise obtain a new current-revision observation. A planner cannot invent a prohibition absent from the user goal. |
| Editor verification | Separate manual-edit and AI-edit checks did not establish mixed Undo/Redo semantics. | Shared authoring guidance requires one application mutation/history boundary and mixed-producer before/after checks. Planner, observer and reviewer apply that contract to editors generally. |
| Checker repair | An authored ZIP reader forgot to advance its directory offset. Its replacement fixed iteration but reduced the notes assertion to the first line. | Distinguish checker defects from product defects, and preserve complete semantic assertions when repairing a checker. A successful partial comparison cannot establish complete preservation. |
| Evaluator attribution | All document comparisons run after the final action, so the Undo failure was labelled `resume`. | Set the stage to `validation` before the document comparisons. The assertion and required grade remain unchanged. |

The eight failed calls comprise six capacity refusals and two correct boundary
refusals: inspection of an unprepared build identity, and a composition root used
as a program-directory root. Missing directory-capture access contributed to the
second mistake. The distinct root contracts remain intact.

The six refused review inputs measured 127,173, 83,089, 83,563, 66,346, 69,647 and
104,435 UTF-8 JSON bytes against the adapter's estimated 64,000-byte allowance.
They are not negative Jev judgments. Admission correctly prevented dispatch.
Two `computer.exec` outcomes had exit code 1 even though the Tool calls completed: both
were the defective authored export checker. The full results were examined.

Approximately 28.6 minutes of cumulative call duration belonged to generation.
Repeated planning and inspection explain avoidable work; provider latency alone
does not explain the trajectory. The final C1 invocation even implemented the
future C3 exporter, changed the candidate and made earlier runtime evidence stale.
The repair preserves bounded stage ownership and removes unnecessary re-entry;
it does not hardcode presentation stages into the machine.

## Validation and limits

Controlled witnesses exercise missing future components, retained later-stage
implementations, changed contracts, exact read/write evidence, invalid citation
repair, shared-root runtime material, service identity replacement and refusal of
a replacement connected to another revision. They use the actual native builder
coordinator and ordinary machine execution with controlled external operations.

Live `model-feedback` fixtures include wrong and correct mixed Undo/Redo,
unauthorized planner restrictions on fresh tests, missing network observations,
and a repaired checker that verifies only a prefix. These check the shipped Jev
reviewer's interpretation; they do not establish the quality of arbitrary
generated applications. The first calibration run matched 32 of 33 fixtures:
a missing implementation was classified as a missing plan requirement. Making
that phase distinction explicit produced 33 of 33 on the next run; an additional
checker-repair fixture passed with the final set of 34 in
`/tmp/berry-eval-SwTqjn/trials/001`. Both preceding calibration trials remain
retained (`/tmp/berry-eval-BKaOBY`, `/tmp/berry-eval-2Y29vW`).

Final `npm run check` passed 1,051 tests, both TypeScript checks and the
architecture boundary check. Four regression scenarios were also run against
the previous implementation in a separate source snapshot: all failed at the
repaired boundaries, including the two later-stage contract variants. The
negative witness is `/tmp/berry-builder-before-9CllpP`; it did not modify the
working tree or the historical product trial.

No source, required input or causal observation is truncated to fit Jev. The
runtime deduplication does not promise that every complete review fits. Meaningful
obligation scopes still require model judgment; indivisible oversized reviews
remain blocked with retained work. No successful new presentation product trial
is implied by controlled tests or classifier fixtures. A fresh immutable Windows
trial is needed to measure the repaired workflow and authored application.
