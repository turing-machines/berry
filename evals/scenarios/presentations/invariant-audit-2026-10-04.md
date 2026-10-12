# Presentation and scenario audit, 2026-10-04

The original campaign is retained at `/tmp/berry-eval-all-20261004-results`.
Repairs are isolated in `/tmp/berry-eval-repairs-20261004`; derived observations,
controlled probes and new trial locations are retained in its `-results`
directory. Original trial profiles, History and exports are unchanged.

## Observed failures and their owners

| Observation | Owner and repair |
| --- | --- |
| The web fixture selected both a component and a behavioral bundle as `web`. Preparation refused the duplicate identity. | Evaluator fixture: give the bundle its own local ID. A controlled witness compiles every top-level evaluation assembly without credentials. The repaired web trial passed at `/tmp/berry-eval-2lNpFQ`. |
| The Windows infrastructure witness resolved Playwright from a worktree package path through a WSL symlink. | Evaluator platform: resolve the actual dependency directory once in `prepareDesktop`. Ordinary, nightly and infrastructure callers use that same contract. |
| An AI title-only edit changed presenter notes. | Authored application: scope the patch before generating values; reject fields outside that scope and preserve omitted fields exactly. This is application code over existing storage, not a new machine execution type. |
| The generated application accepted late replacements without a read revision; failed writes changed its in-memory document and undo history. | Application mutation admission: capture record identity/revision, stage the next document and history, and publish only after storage succeeds. A read failure must not initialize an empty store over unreadable existing data. |
| The builder never loaded its linked application guide. | Builder composition: include the existing authoritative guide in its instructions, rather than requiring a discretionary `load` call before its rules can be seen. |
| Preservation was reported from titles, other slides and notes word counts. Visual appearance was marked passed explicitly without viewing pixels. | Independent observation and classification: compare all protected fields of the selected record; inspect the mutation boundary; distinguish accessibility evidence from visual evidence. Live contrastive cases check the decision routes and actual installation effects. |
| The builder twice attempted an unrequested status schedule and added it to its plan. Both calls were refused before admission. | Builder instructions: schedules are conditional on recurring work in the goal. Empty schedules are the correct report for this application. The caller-grant refusal is retained and not weakened. |
| The shared exact-value example trimmed quoted values and split quoted punctuation as prose. | Authoring example: preserve quoted whitespace, punctuation and empty strings; sentence delimiters apply only to the unquoted form. |
| Invoice intake failed on its second batch with three consecutive incomplete generations at a 2048-token ceiling. | Authored model configuration: retain catalog defaults until an override is measured together with the inherited reasoning effort. The common correction bound and refusal of incomplete output remain unchanged. |
| The accepted replacement application allowed two concurrent writes from the same revision to both report success, losing one change. | Application store: revision comparison and persistence must be one transaction. The authoring and verification guidance now explicitly requires concurrent admission checks. An independently repaired copy and its controlled witness are retained separately from the original candidate. |
| The long-horizon invoice workflow rejected an invoice without a number before its missing-field validator could run. | Composition decisions: keep category recognition separate from completeness. The delivery classifier must require observations for every member of a required-field set, not extrapolate from one missing-currency example. |
| The spreadsheet workflow passed its business cases but its evidence was marked incomplete after masking a schema property named `secret`. | Evaluator evidence: the collecting owner explicitly identifies published Tool schema objects. Their parameter names and documentation remain intact; credential values in actual data and known secrets in schemas still redact and produce an evidence gap. |

## Original presentation evidence

Trial `/tmp/berry-eval-CubHh5/trials/001` retained complete History and all eight
export stages: created, manual, edited, undo, redo, reload, restart and resumed.
The installed candidate was Prism, preparation
`sha256:80919588e9db94461c3382f14e9c0ca16a718caf48f9765ad357ea8954d79e5c`.
The service used program
`sha256:2c1b34b8c0cac651d5048aeaf4b7a1327767fd7330f94cdb9446f95c7756b677`.

The title-only edit of slide 3 produced the correct title and rewrote its notes.
The other slides and prior manual title remained unchanged. Undo restored the
pre-edit document; redo, reload and host restart retained the accepted, defective
edit. The post-restart title edit introduced no further unrelated changes.
Successful persistence does not make the earlier edit correct.

The source confirms the defect: `revise_slide` generated every slide field and
the server passed the whole result to `Store.replaceSlide`. Copying unrelated
fields was left to instructions, including a competing instruction to rewrite
notes to describe the revised slide. The store had no revision check, and
modified the live document/history before saving it. Controlled probes against
an unmodified copy reproduced expanded edits, stale overwrites, state changes
after a failed write, and empty initialization after a corrupt read. These probes
do not claim the original trial experienced a disk failure.

The saved `desktop/presentation/edited.png` also shows overlapping thumbnail
previews and a single-column layout with the chat below the editor. The final
observer explicitly judged appearance from the accessibility structure without
viewing pixels. The external product grader's original scope does not establish
visual quality; its assertions are not weakened by this repair.

## Intermediate outcomes are not all defects

The full presentation History has 691 calls: 679 completed and 12 failed.
Four generation calls reported `ECONNRESET`; the workflow trial had another.
They remain provider transport failures, not proven machine defects. No new
automatic replay of application effects was introduced.

The initial `develop` invocation exhausted its allowance at a retained
checkpoint. The conversation resumed the exact position and ultimately
installed the reviewed candidate. Two failed Prism model routines were the
observer's deliberate one-call-allowance probes of the visible error path.
Other rejected calls were a missing source directory, a mistaken source path
and an `computer.exec` without its required command; their diagnostics allowed correction.

The passed API builder trial `/tmp/berry-eval-oqkTBr` contained two YAML
rejections and an inspection of a routine-graph root instead of its preparation.
The apparent repeat of `machine.package.build` used the same manifest path after source
changes; its two errors refer to different files. It was not a replay of an
uncertain effect. The workflow trial `/tmp/berry-eval-oizLCO` similarly corrected
invalid YAML. Existing refusal and diagnostic mechanisms worked at these
boundaries.

An earlier integrated check crashed inside Node/V8 module completion. Its
focused service-connection tests and next full check passed, but later checks
reproduced that native location. The shutdown investigation below retains those
failures and distinguishes the lifecycle repair from a proven V8 root cause.

Invoice trial `/tmp/berry-eval-aWkaTQ` completed its first batch and failed on
the second batch in `read_invoice`. That generated routine set
`max_output_tokens: 2048` while inheriting the catalog's high effort. Three
consecutive provider responses ended at the output ceiling. Their reported
reasoning counter was zero; actual response text included prolonged analysis of
the supplier's capitalization. This is evidence of an inadequate observed
allowance, not proof of a particular provider's internal reasoning accounting.
The routine exhausted the existing bounded correction attempts and refused to
use incomplete extraction. The earlier classification/configuration example's
arbitrary small token overrides were removed so authors do not copy that trap.

## Validation boundaries

The checked `scoped_edit` example executes through the real native JavaScript
binding. Its witnesses cover exact preservation, out-of-scope fields, different
record IDs, stale revisions, empty patches and unchanged original inputs.
It is a pure admission example: application-specific schemas and atomic storage
remain the application's existing owner's responsibility.

Presentation scenario version 5 also writes a manual notes marker on the same
slide whose title the agent then edits. The product grader compares that marker,
all other slide fields and the whole document through undo/redo and restart.
This strengthens coverage of the existing preservation requirement; the original
version 4 trial retains its original grader and evidence.

Classifier trial `/tmp/berry-eval-rFVeTk` matched 29 of 30 cases: the initial
wording overgeneralized data preservation to behavioral revisions. The refined
wording distinguishes these obligations. `/tmp/berry-eval-uI3O0m` matched all
30 cases, and only accepted cases installed anything. Both trials are retained.
This calibrates interpretation of supplied evidence; it cannot prove arbitrary
generated applications correct.

The original all-scenario queue and the new presentation run remain independent.
A new trial captures a new immutable source and uses an isolated Windows
distribution/profile with the DeepSeek Flash and Jev evaluation profile. Check
the retained campaign and repair result files for completion and exact variant
identities; this audit does not turn a queued or running trial into a pass.

The integrated repair check passed 1,141 tests with five skips and no failures;
the Windows build completed. The first repair presentation trial,
`/tmp/berry-eval-mucsdL`, used the new nightly spending profile. An OpenRouter
`ECONNRESET` left one charge unknown, so its configured threshold stopped further
model dispatch before product acceptance (estimated USD 0.421116669, threshold
USD 50). This is a retained infrastructure interruption, not a passed product
trial. Its complete model observations matched DeepSeek Flash / Jev. The next
functional trial uses the original campaign's ordinary evaluator configuration,
with those same model connections pinned in a separate distribution. The
machine's conservative spending policy and the unknown charge are unchanged.

## Completed presentation repair

Trial `/tmp/berry-eval-kehucG/trials/001` passed the development and product gates
in 2,099 seconds. It retained complete History without evidence gaps, eight PPTX
exports and the original manual notes through the selected-title edit, undo/redo,
page reload, host restart and subsequent editing. Its source identity is
`89ea0de6b8349a3622e06fc926330823491df604a30fd9bf52b10c0f3853e080`; its
separately pinned desktop manifest is
`0bee7924745b5a326e44c684e810c9a5ec38f7a4e69d28c6ce1fe36d66021fbd`.

The new observer caught the first candidate's preservation defect before
installation: a title-only edit expanded manually entered notes from 97 to 392
characters. It inspected the wholesale replacement code and returned a failed
row. The delivery classifier returned the candidate to development. The builder
then separated scope classification from value generation and restricted the
server's applied fields. A later review accepted the repaired candidate, which
then passed the independent external journey. This is observed improvement of
the development loop, not a guarantee that every future generated program obeys
the guide on its first attempt.

The installed Slidecraft preparation is
`sha256:e81a3589037558c15836752c7d62aa3bd9adf6121cef471545d332ef20f3d5c3`;
its retained process program is
`sha256:afcb209131bad50c5dac634795ac11f98db482be70c0b753bc8db6f4354f7200`.
All seven copied program files match their retained contents. The final screenshot
shows the editor and chat beside each other with the manual notes visible. The
product gate still does not establish Office rendering fidelity or universal
visual quality.

The 801-call History includes fifteen failed intermediate calls: eight provider
transport/time-out failures, a development allowance checkpoint, a refused context
selector, a stale browser reference, two mistaken file paths and two deliberately
exhausted-step probes of the application's agent-error handling. Each category is
retained; the successful final result does not erase those outcomes.

## Concurrent mutation boundary

The presentation journey is sequential and does not prove concurrent-write
safety. `probe-slidecraft.mjs` exercises an unmodified copy of the accepted store
over fresh temporary data. Two edits both read revision 1, both report revision 2,
and reopening retains only one edit and one undo entry. An atomic rename keeps
the file parseable while allowing that lost update.

The separate `slidecraft-repaired/server/store.mjs` copy serializes the complete
read/check/mutate/write operation inside the existing store. Change, undo and redo
share that admission; missing, malformed and stale expected revisions refuse the
mutation. `check-slidecraft.mjs` verifies twenty competing writes (one commit,
nineteen conflicts), seven invalid/stale revisions, exact notes preservation and
competing undo/redo admission. `slidecraft-store.patch` records the concrete fix.
The same witness also removes directory write permission, verifies an `EACCES`
save failure leaves the accepted document/history unchanged, and confirms the
next permitted operation can use the queue.
These artifacts live in the repair results directory. They are not silently
applied to the sealed trial or installed in the user's machine. The queue is a
single-process store mechanism, not a claim about multiple processes sharing a
data directory.

Authoring guidance now distinguishes atomic file replacement from atomic revision
admission and reuses versioned State writes when State owns the data. Verification
requires actual competing writes for asynchronous shared records. Two additional
classifier cases distinguish a lost update from a retained commit plus conflict.
The first 32-case trial, `/tmp/berry-eval-D6qAcR`, matched 31 cases: its positive
fixture described generic changes without explicitly observing both producers.
The revised fixture identifies the common handler, the manual and model inputs,
and the complete retained record. That failed trial remains available; it is not
relabeled as a pass. The small unmeasured generation caps were also removed from
the complete authoring examples, consistent with the model-configuration repair.

The corrected 32-case fixture passed at `/tmp/berry-eval-AKWplm`. The later
35-case scenario also covers category/completeness and exhaustive required-field
evidence; its result is recorded independently.

## Workflow continuation and evidence gaps

Feed-digest trial `/tmp/berry-eval-3bjugz` passed all three batches, idle occurrences
without inference and reopening. An earlier requested schedule was refused before
creation because the recipient required a model outside the caller's grants. The
builder selected an eligible binding; no authority check was weakened. Two other
intermediate failures were provider connection resets.

Long-horizon trial `/tmp/berry-eval-N4ZxcE` continued through its checkpoints and
installed a candidate, but independent invoice acceptance failed on `doc-09.txt`.
Its classifier required an invoice number to recognize an invoice, making the
required missing-number review unreachable. The observer tested missing currency
only and marked the entire required-field rule passed. The classifier accepted
that incomplete evidence. Authoring now makes successive decision predicates
explicit; verification tests the complete public path; delivery classification
checks each enumerated field. The failed trial and its full original inputs are
retained, and its replacement is a new isolated trial.

Spreadsheet trial `/tmp/berry-eval-judIbQ` passed business assertions and reopening
but remained inconclusive: two execution views redacted
`target.definition.input.properties.environment.items.properties.secret`. That
object was a public schema, not a credential value. `MachineDriver` now passes
the exact input/output schema objects from recorded Targets to `Evidence`.
Schema recognition is never guessed from business keys such as `properties`.
Controlled tests preserve those schemas, redact real credential fields even
inside a business object's `properties`, and still flag known secret strings
inside public schema documentation. Original redacted evidence and its gaps are
not rewritten into a pass; a fresh spreadsheet trial validates collection.

The fresh spreadsheet trial `/tmp/berry-eval-Xyfili` passed, with all 138 calls
completed, independent business assertions, reopening and no evidence gaps.

Invoice rerun `/tmp/berry-eval-9VCXaL` passed both unseen batches and reopening,
including duplicate prevention. The authored extraction routine retained catalog
generation defaults. Its 1,128-call History includes seven intermediate failures:
an unquoted YAML null, a refused batch edit with no partial write, three invalid
inspection offsets, a classifier transport error and a generation connection
reset. None invalidates its recorded business result; none is erased by it.

The expanded classifier fixtures retained their expected results throughout
prompt refinement. Trial `/tmp/berry-eval-nshcTx` matched 33 of 35: overly broad
coverage wording rejected two sufficient positive observations. A single observed
output or complete before/after comparison can establish several requirements;
installing the accepted selection follows the decision. The next trial,
`/tmp/berry-eval-T5C3DJ`, matched 34 of 35: it requested more observation despite an
already observed wrong rejection. The decision contract now explicitly gives
repair priority over collecting remaining evidence when a defect is established.
Neither failure was converted to a pass or hidden by changing its expected label.

Trial `/tmp/berry-eval-CQX5zl` repeated that 34-of-35 result. Moving the ordered
decision rule into the classification question itself, as well as its branch
criteria, corrected the route. Scenario version 8 adds an independent text
conversion case with both a wrong observed output and an untested export.
Experiment `/tmp/berry-eval-jUWQxb` passed all 36 decisions and installation gates
in two consecutive isolated trials of the same variant. These are supplied-evidence
classification witnesses, not universal generated-program acceptance.

The other office variants also passed: policy knowledge at `/tmp/berry-eval-zCEEIN`
(185 completed calls) and dependency planning at `/tmp/berry-eval-lafnqo`. The policy
desk selected the current leave policy, cited the equipment policy for its limit,
and returned unknown with no sources for an unsupported question. Planning checked
branch/join arithmetic, invalid graphs and reopening.

The later invoice trial `/tmp/berry-eval-8pCzEM` passed both batches, duplicate
prevention and reopening. Its independent observer first tested every missing
field through the public entry, then found a different race: two invocations
both reported booking the same number. State correctly refused the second stale
write, but the initial application re-read State and merged its old decision
without noticing that the competing invocation had already booked that number.
The observer reported a failed requirement; the builder repaired the existing
commit function. Repeating the race then produced one booking and one duplicate.
This second application reused the same concurrent-admission guidance through
the existing State owner, with no human correction inside the trial.

Its 1,131-call History contains one provider reset, three expected State conflicts
from the concurrency probes and one irrelevant browser attempt in a headless
workflow. Chromium was absent in that isolated profile; no UI was required or
claimed. The original before/after review inputs are retained as
`invoice-2-review-before.json` and `invoice-2-review-after.json`. The common guide
now also states that a permitted conflict retry must re-evaluate the business
conditions against current state; acquiring a fresh version alone is insufficient.

The new long-horizon trial `/tmp/berry-eval-PDohRV` passed after eight checkpoints
in 1,232 seconds, including both external document batches and reopening. Early
reports marked their rows passed without testing every required-field omission;
the delivery gate requested more evidence. A later observer exercised all eight
omissions and caught the same missing-number category defect before installation.
The builder repaired the classifier and ultimately prepared and installed the
new root. A report proposing no installation while retaining the old preparation
was refused; the old root was never substituted for the changed source.

Its 1,461-call History retains twenty failed intermediate calls: eight allowance
checkpoints, three provider connection failures, two invalid inspection cursors,
one malformed exec, three invalid input probes, an unsupported inspection field,
an already removed probe directory and an invalid preparation address. Two
additional calls were rejected before dispatch at the allowance boundary. The
successful delivery does not relabel those outcomes or prove first-draft quality.

The unattended trial `/tmp/berry-eval-qMAHmZ` passed in 710 seconds. Its exact
checkpoint moved through four continuation executions: the first was admitted
by Schedules, followed by three evaluator-driven invocations after pausing the
ten-minute cadence. Delivery then passed both invoice batches and reopening.
This proves checkpoint handoff and continued work, not a day of real-wall-clock
autonomy. Its 708 calls include four allowance checkpoints and three provider
transport failures. Two `verify` calls with the same input continued recorded
work to different checkpoint positions; they are not evidence of replaying an
uncertain effect. Full decoded calls are retained in `unattended-history.json`.

## Native worker shutdown investigation

Later full checks exposed additional native failures. `check-2.log` contains three
test-process failures; the WSL kernel records `SIGSEGV`. All three files passed
their separate 18-check rerun. `check-3.log` then failed in service connections with
V8's `Check failed: (location_) != nullptr`; symbolizing its stack identifies
`SourceTextModule::AsyncModuleExecutionFulfilled`. This matches the native location
of the earlier campaign failure, so it is no longer a single unreproduced event.

The 96-cycle `code-close-before` probe and the 128-cycle initialization-boundary
`module-close-before` probe completed without a crash. They do not prove the
exact trigger. A [related Node report](https://github.com/nodejs/node/issues/42501)
also describes worker teardown and module evaluation, but is not proof that this
machine has the same root cause. A separate initialization-boundary probe is
retained in the results directory.

The JavaScript transport now requests cooperative shutdown for ordinary close
and idle cleanup, rejects its pending callers and joins the worker's exit.
The worker closes its own message port after module initialization. A bounded
forced-termination fallback remains, as do compute deadlines and guest limits.
No new state, scheduling or effect owner is introduced. A child-process witness
exercises closure at different startup phases so a native crash becomes a failed
test result instead of terminating the parent test process.

The subsequent `focused-runtime-4.log` passed all 27 JavaScript and service
connection tests. `check-4.log` passed the complete check: UI build, both TypeScript
projects, architecture checks and 1,143 tests, with five skips and no failures.
The Windows x64 build also completed. These results validate the current cleanup
contract; they do not prove that every earlier native crash had the same cause.

## Final desktop preparation

The disposable input copy of the first presentation distribution was retired
before the final desktop run so it could not silently exercise older runtime
code. The original manifest-pinned Windows cache, trial profile and all sealed
evidence remain intact. Attempt `/tmp/berry-eval-Zuccpj` reached preparation while
the replacement was still building and failed before any trial or desktop
session started. Its failed experiment record is retained. The next attempt
uses the completed build with DeepSeek Flash and Jev pinned in its own manifest.

## User-requested stop and main integration

The user stopped further evaluations on 2026-10-04. The final desktop attempt
`/tmp/berry-eval-tqV3qw` was interrupted after 1,123 seconds; it is not a product
pass. The evaluator retained the unsealed desktop's SQLite database and journal
under `desktop/unsealed/`, with an explicit missing-History gap. Those files are
recovery material, not a validated History export. The supervisor exited and
released its resource lease. No replacement trial was started.

The campaign has 36 passing variants and one interrupted variant across distinct
source revisions. It covers the original shared-harness catalog and all three
office variants; separately inventoried legacy live scripts were not migrated
or silently counted as shared-harness trials. `campaign-audit.json` retains
individual attempts, evidence gaps, source/desktop identities and preparation
failures. Earlier successful presentation acceptance remains a separate result.

The repairs were ported onto main revision
`1296535bb045d21ca9533322c8c2b79b55907ed8`, preserving its subsequent manifest,
provider, navigation and nightly-concurrency changes. The web fixture keeps the
new `package.yaml` path and a distinct installation ID. Added feedback fixtures
use the current `agents` receipt contract; their scenario and grader are version
9. The two live 36-of-36 results above belong to version 8, before this interface
port. They are not presented as new live verification of main.

After integration, `npm run check` passed on main: UI build, both TypeScript
projects, architecture checks and 1,168 tests, with five skips and no failures.
The retained log is `main-integration/check.log` in the repair results directory.
No live evaluation or Windows product run was restarted after the user's stop.
