# Presentation trial HYNXNf: retained work and review flow

Source: `2889c5fe`, before the recorded runtime-template and shared-context
changes in `b42b4d4e`. Trial: `/tmp/berry-eval-HYNXNf/trials/001`.
The complete retained History was decoded, including nested calls, refused
admissions, successful Tools returning failed process exits, and the external
product journey. No historical execution was restarted for this audit.

The trial failed after 2,733,051 ms. Its 4,489 events contain 63 executions and
896 calls: 882 completed, 13 failed and one uncertain outcome, plus one admission
refusal without a dispatched call. There were 249 generation calls across the
builder and product, consuming 2,394,365 ms in total. The builder performed eight
implementation stages, four planning stages and three independent observations.

The external application journey passed creation of eight slides, manual edits,
selected-slide AI revision, undo/redo, editable PPTX export with notes, page
reload, whole-host restart and another AI edit after restart. The trial still
failed: Agent Builder's coordinator hit `JavaScript input limit exceeded`, never
completed acceptance, and reported unfinished work. A working external journey
cannot retroactively complete that failed delivery contract.

## Machine and adapter boundaries

| Evidence | Cause and repair |
| --- | --- |
| `call/11/0` and `call/17/0` failed with the JavaScript input limit after the final observer inspection at `call/4292/0`. | Code transport serialized every completed predecessor call in `StepInput.background` at every native continuation, although guest replay needed only inherited-call presence and pending status. It also duplicated current results already present in `calls`. The shared adapter encoder now transports exact position-local inputs, results, state and deliveries once, with inherited status separately. Full History, late notifications, completion barriers and the 4 MiB limit remain unchanged. |
| `call/2283/0` tried to stop the invented ID `service:111f8a88a903? no` and became `unknown`. | The absent-record lookup threw an untyped exception before any stop effect. It now returns the existing typed service refusal, explaining that no stop occurred and where to copy a real ID. Failures after dispatch/storage/driver effects still retain their ordinary uncertainty. |
| Screenshot calls `3196/0` and `3282/1` returned file links without media. | Both supplied `filename`. The installed Playwright MCP deliberately registers an inline image only when that argument is absent, despite its filename description not explaining the distinction. Shared Tool guidance and file-only result feedback now state the contract. The verifier omits filename for pixels or reads the exact saved image. No second hidden capture or filesystem read is introduced. |
| One generation connection failure at `1247/0` recovered. | Existing native retries already handled this transient provider failure. No additional retry owner, provider guess or deadline renewal is justified by this trace. |

The transport repair is not evidence of unlimited resident memory: a single code
position's actual input, replay transcript or result may still exceed its declared
limit. Older completed values remain retrievable through their ordinary History
identities; they are not automatically exposed to another position's code.

## Composition boundaries

| Evidence | Cause and repair |
| --- | --- |
| Agent/backend source reviews repeated after each UI service replacement. | Source subjects included all mutable service IDs. Source acceptance now depends on exact source/component identities without service instances. Behavior, integration and visual subjects retain service identities. Availability is still checked before delivery. |
| Six UI source rejections occurred before the stage was replanned. The initial change deferred export while its obligation demanded a complete interface. | The reviewer now receives the actual owning change. A contradictory derived stage/check returns to planning while preserving the user's required feature. A source rejection followed by unchanged source returns to planning; an unchanged rejected subject after planning stops before another paid review. |
| Implementing workers repeatedly surveyed revision directories and sometimes resumed older copies, reintroducing already addressed defects. | Each next worker receives the preceding exact receipt and summary with current source/revision/data locations. Hints must be checked against retained prepared bytes. A directory, package label or service replacement cannot establish a source repair. |
| Runtime review refused 174,647 bytes and then 144,497 bytes against a 128,000-byte allowance. Replanning repeated broad discovery and retained the same creation obligation. | Capacity repair now follows attributed fields and phase. Whole source module partitioning cannot repair oversized `observation.calls`. Independent behavioral criteria may reuse complete causal observations from one journey; source/evidence summaries and success-only slices remain prohibited. Rewording a report with the same obligation and observed call set cannot retry an unchanged refused review. An indivisible oversized check remains blocked. |
| The verifier reported that it could not correlate UI creation with the exact native result. It also sent detail arguments to the traffic-list Tool at `3172/0`. | The focused assembly and verifier now grant existing `machine.execution.list` and `browser.network_request`. Discovery follows ordinary authority and cursors; inspection reads the matched full execution. An application should retain its real execution receipt beside the request/result. No new tracing registry, invocation or permission bypass is added. |

The new checks preserve earlier accepted requirements only when their full
subjects remain current. They cannot accept a changed preparation, silently
waive a feature, manufacture visual evidence, or infer a result from an HTTP 200.

## Other unsuccessful and inefficient actions

These observations were examined rather than counted as successful work merely
because the enclosing Tool completed:

- Five `computer.exec` results had a nonzero process exit. Two scripts had JavaScript
  syntax errors (`1005/0`, `1954/1`); two UI source checks used missing or
  file-specific text/selector assumptions (`1338/2`, `1353/0`); the first PPTX
  check resolved a relationship against the wrong package location (`2967/0`).
  Later calls corrected the probes. Source assertions are not substitutes for
  rendered behavior, and a failed probe must distinguish its own defect from a
  candidate defect. These were authored test errors, not shell Tool failures.
- A nonexistent `revisions` directory, driver-binding hashes used as preparation
  identities, a service ID used as an execution, an invented unreadable guide
  address, and a stale browser element were correctly refused. Guidance keeps
  exact receipts and fresh observations authoritative; admission is not relaxed
  to accept guessed identities.
- `web.fetch` refused a loopback URL as designed. Local application inspection
  belongs to the granted browser or process capabilities, not public-web access.
- Two client transport resets were retained during final observation. The trace
  does not establish their underlying socket cause. Existing bounded observation
  retry applies; no claim is made that the guest-transport repair explains them.

The twelve builds returned distinct content roots. Repeated source checks and
discovery, rather than identical build requests, account for much of the avoidable
flow in this trial. The final external journey exercised real useful behavior;
the remaining failure was in producing and accepting the complete development
result. Original failed reports and all 615,862,043 bytes of bundled History
remain retained; this audit is an index to that evidence, not its replacement.

## Verification

Focused regressions cover large predecessor outcomes, exact current results,
inherited-call settlement and notification replay, pre-effect stop refusal,
unchanged-source acceptance, no-progress replanning, retained worker handoff and
unchanged capacity refusals. Browser checks exercise both inline pixels and
explicit file-only capture. Contrastive live classifier cases distinguish a
contradictory deferred stage, an actual missing current feature, and a satisfied
bounded stage. These witnesses are separate from a new full presentation trial.

- `npm run check`: both TypeScript projects, architecture checks, UI build and
  1,006 tests passed (`/tmp/berry-retained-work-final-check.log`).
- Live `model-feedback`: all 27 expected decisions matched at
  `/tmp/berry-eval-wDpA9r/trials/001`, including the three new stage contrasts.
- Live Agent Builder: creation, independent verification, installation, revision,
  retained old behavior and reopening passed at `/tmp/berry-eval-2GoM9y/trials/001`
  in 274,713 ms. Its 164 calls included one refused numeric input to the declared
  string-only agent; all final delivery assertions passed.
- Windows was rebuilt locally (`/tmp/berry-retained-work-desktop-build.log`)
  and passed the isolated desktop smoke at `/tmp/berry-eval-2kTCzc/trials/001`.
  The user's installed machine and profile were not used as test fixtures.
- The full presentation product scenario was not rerun during this audit. Its
  original unsuccessful result remains unchanged; the narrower witnesses above
  do not establish a new presentation-product pass.
