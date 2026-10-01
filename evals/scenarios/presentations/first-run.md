# First presentation application trial

Date: 2026-10-01. Scenario version 1. Trial:
`e69672a7-d7f4-4565-b241-30d22fe778ce`.

The shipped developer received the complete request once through the isolated
Windows desktop. It authored Folio, a presentation editor with a slide list,
canvas, manual title/notes fields, adjacent chat, multiple documents and PPTX
export. The evaluator did not supply or repair application code. Generation used
the shipped GPT-6 Luna/OpenRouter selection. Jev remained the independent checker.

The run ended after 831,430 ms (13 minutes 51 seconds). It did **not** pass.
The development composition retained its work with `done: false`; it did not
silently rebuild the application or waive a failed review.

## Observed behavior and limits

The full journal contains 238 calls: 233 completed and five failed. It includes
81 completed generation calls, including service-initiated application work.
These are call counts, not independent user requests or paid classifier calls.

The builder made one build, one preparation and one application service. Its
recorded browser work created two eight-slide documents through the authored
process and native model routines, edited titles/notes, performed a selected AI
revision, clicked undo/redo, reloaded, switched documents and invoked export.
The retained screenshot shows the actual editor beside its chat. This establishes
substantial construction and browser activity, not the correctness of every edit.
The builder did not verify a backend restart.

The scenario's independent UI/export/restart sequence was not reached: version 1
stopped at the development acceptance gate. A screenshot and the builder's own
summary are not substitutes for those checks.

| Finding | Evidence | Boundary and response |
| --- | --- | --- |
| Repeated malformed file version | Calls `104/0` and `118/0` passed the same 70-character invented version; the complete returned version is 71 characters. Both were reported as stale-version conflicts. | Workspace adapter: write and edit now share lexical validation, separately from exact version comparison. Invalid input never becomes overwrite permission. |
| Source review could not be admitted | `developer_check_sources`, call `1069/0`: prepared request 72,417 bytes exceeds the 64,000-byte conservative per-question admission allowance. | Development composition/model capacity: no provider inference was dispatched. Do not call this a measured tokenizer overflow or an API failure. |
| Runtime review could not be admitted | `developer_check_runtime`, call `1069/1`: prepared request 242,613 bytes exceeds the 128,000-byte request allowance; repeated complete document/revision state contributes materially. | Development composition: both review inputs remain complete. No truncation, model substitution or retry of the same oversized input was introduced. The parent `developer_check` failure is propagation of these refusals. |
| Full History evidence was interrupted | Original sealed evidence records `TypeError: terminated`. The scenario allowed 256 MiB, but desktop configuration, export and grading each contained a separate 128 MiB ceiling. | Evaluator: export now uses the remaining declared evidence budget; grading admits the verified retained file size. |
| Undo does not restore the prior title | Independent execution of the retained `api-final.md` in Berry's JavaScript runtime: `Before → edit After → undo → After`. No models or original trial state were involved. | Authored application: `snapshot()` retains the same slides array that the following mutation modifies. General builder guidance now requires before/after data comparisons and immutable prior revisions. The original application was not hand-patched. |

Call IDs above share the prefix
`0b96a97d-339b-4d38-8747-d10400fd510e/call/`.

## Independent witnesses after the run

The closed trial SQLite store was read without starting a Machine or writing to
the database. A separate forensic export recovered the complete validated History
closure, 184,633,522 bytes. Original sealed evidence and its failed report remain
unchanged; this recovery does not turn that trial into a complete pass.

The repaired evidence owner and trajectory grader accepted that closure with a
256 MiB budget and audited all 238 calls. A separate 128 MiB evidence owner refused
it, retained a gap and published no partial history entry. File tests distinguish
malformed versions from well-formed stale versions and assert unchanged bytes and
directories. Presentation grader negative witnesses reject broken undo, lost
manual edits, changes to unrelated slides or notes, restart loss and image-only
slides.

Scenario version 2 grades development acceptance and application behavior
independently. When a review refuses but a runnable candidate exists, the product
journey continues to gather evidence. Every required grade must still pass;
runtime success cannot replace source review.

## Remaining architectural issue

The shipped development review assumes all sources fit one source assessment and
all observations fit one runtime assessment. That assumption already fails for
this modest editor. Increasing a byte allowance beyond the selected model's
declared admission contract or summarizing away evidence would conceal it.

A scalable replacement needs explicitly scoped review obligations, exact retained
evidence for each obligation, cross-component contracts, and an aggregate verdict
that cannot omit an obligation or present a local review as a complete review.
This is a design requirement for the development composition, not a new Control
execution type. It has not been implemented or validated by this trial. Until that
contract is settled, the existing honest capacity refusal remains preferable to
claiming acceptance from incomplete evidence.

Further product stress cases remain separate: edits while inference is pending,
concurrent clients and documents, partial creation failures, larger decks, imports,
charts, and actual Office rendering/repair behavior. The current text/notes ZIP
inspection does not prove full OOXML conformance or rendering fidelity.

Local private evidence: `/tmp/berry-eval-DTyz1f`; forensic recovery:
`/tmp/berry-presentation-forensics`; large-evidence witness:
`/tmp/berry-presentation-evidence-witness-YuM6Bd`. These paths are not portable
fixtures. Do not publish the raw History, which includes model continuations.
