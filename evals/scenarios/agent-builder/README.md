# Agent Builder

The shipped composition lives in `bundles/agent-builder`. It is self-contained:
the common `task` composition does not select, run or judge its stages.

```text
agent_builder: conversation
    |
    +-- develop (asynchronous, original request captured by code)
            |
            +-- advance_development -- native next loop ------------------+
            |       |                                                    |
            |       +-- plan_development -> review_requirement            |
            |       +-- implement_change -> exact candidate inspection    |
            |       +-- verify_requirement -> review_requirement ---------+
            |              |                       |
            |              | missing observation  | concrete defect
            |              +<---------------------+--> owning change
            |
            +-- complete requirement coverage on current revisions
            +-- recheck availability -> ordinary installation selections
            +-- retained report and actual delivery receipts
```

Every source filename matches its declared `name`. Supporting ECMAScript modules
contain pure plan/identity/evidence logic. The composition adds no machine type,
scheduler, private retries, lossy classifier summaries or alternate installation
path. The machine's normal call/step/deadline allowances bound all continuations.

## Contracts

A plan contains components with dependency contracts, acceptance requirements
and ordered changes. Each requirement belongs to one change. Requirements cover
source, behavior, integration and visual observations as applicable. A callable
component requires behavior or integration coverage. Connected components need
integration coverage; a screenshot is additional evidence, not a functional test.
Preliminary discovery occurs inside planning. A returned change produces or reuses
prepared components and has acceptance requirements; it cannot be a discovery-only
stage whose report requires a nonexistent candidate. Required component dependencies
must be available in the same or an earlier change. Planning feedback retains the
rejected proposal and collected structural defects; acceptance clears stale feedback.

An implementation returns `decision: ready`, `replan` or `blocked` alongside the
complete current mapping of components to prepared
roots, native source names and resource URIs, plus exact service IDs and proposed
installation selections. Every retained source/resource must be in scope. Large
applications use focused source obligations and explicit cross-component checks;
an indivisible review that exceeds model admission remains unverified. Evidence
is never silently truncated to obtain acceptance.
`ready` requires the assigned candidates. `replan` retains completed work while
correcting an impossible derived stage; `blocked` identifies a required unavailable
capability. An unchanged invalid candidate mapping returns to planning after its
failed correction, including a nonconsecutive A/B/A cycle and changes in report
prose or ownership ordering. Empty placeholder
content cannot stand in for missing declared dependencies. An identity-only
assembly references its actual prepared composition and available dependencies.
The next implementing worker receives the previous worker's receipt and summary,
including current revision/source paths. These hints locate retained work; exact
prepared bytes and observations remain authoritative. A replacement service or
directory name cannot stand in for repairing unchanged rejected source.
Component IDs belong to the current accepted plan. Renaming, splitting or merging
them never requires preserving retired labels or rebuilding unchanged bytes.
An explicit replan/blocked decision can leave an invalid report: its receipt and
proposal remain retained without replacing the last validated candidate. Report
validation cannot prevent the request to repair the plan that made it impossible.

The verifier is a separate generator with observation and execution tools. It
receives one obligation and records the real candidate journey. Its granted
`exec` can mutate host files: role separation is not a host security sandbox.
Tests must use isolated application data and respect the exact tested revision.
Code independently reads complete paginated work/test records. Jev chooses
accepted, revise, observe, replan or blocked and a finite reason. Replanning
corrects derived obligations against the unchanged user goal and retains existing
candidates; it cannot excuse an implementation defect by removing a user demand.
A source review cannot
be replaced by a worker's assertion, and visual review requires an actual
screenshot observation by the image-capable verifier. This remains a model
judgment, not a mathematical proof of rendering quality.

Requirement identity includes the original goal, prior report, component
contracts, exact preparations, scopes and selection proposals. Runtime and visual
subjects additionally include service IDs; replacing a service does not invalidate
unchanged source acceptance. Structural equality is
independent of JSON key order. Revised candidates invalidate affected reviews.
Transitive dependency identities participate in that comparison even when the
dependent component's own prepared root is unchanged. Source evidence includes
the composition descriptor and dependency identities without duplicating their
complete implementation bytes into every local review.
Live availability is checked again before delivery. Preparation pins immutable
resources and grants; mutable process files and external state still require
explicit snapshot/version discipline in the authored application.

Each review also receives prior accepted obligations contained in its component
scope, with their full requirements and recorded call receipts. Their component
IDs select exact shared components/artifacts already present in the request;
goal/context, selections and the applicable services are shared too. Only checks
whose full subjects still match the current candidate are included. No source
or evidence is summarized: duplicate identity records are factored out and full
original checks remain in History. A delivery-readiness obligation
can use those results without repeating successful runtime experiments; it does
not stand in for the later installation receipt.

Known review or observation failures retain the candidate. A typed review-capacity
refusal requests a meaningful scope replan; an unchanged refusal or unavailable
capability stops as blocked. These paths never restart completed implementation effects. Unknown outcomes and
cancellation preserve ordinary machine semantics. Installation is a sequence of
normal compare-and-set operations; a conflict preserves earlier successful
receipts and does not claim atomic multi-selection delivery.
Missing source scope returns to planning; it is not a pending runtime observation.
Repeating the same insufficient scope after replanning stops without another
unchanged review. A returned `develop` result with `done:false` has ended: pending
requirements do not imply that a background review is still running.
The same rejected source after a proposed implementation correction returns to
planning. If its subject remains unchanged after planning, work stops with the
candidate retained. A check demanding a feature explicitly deferred by its owning
stage is a plan conflict; it must be reassigned or the stage corrected, without
removing the user's requirement. Review-capacity repair follows the attributed
phase: source-module scope changes cannot repair oversized runtime observations.
Rewording a report while retaining the same obligation and observed call set does
not authorize another unchanged refused review.

The verifier uses ordinary `list_executions` discovery and `inspect_agent` to
correlate permitted UI/process work without repeating inference. Browser traffic
lists and individual response inspection are distinct Tools. Screenshots with
`filename` are file-only in the installed Playwright driver: obtain inline pixels
by omitting it, or read the exact saved image before making a visual judgment.

## Witnesses

```sh
node --test tests/agent-builder.test.ts tests/agent-builder-ui.test.ts \
  tests/invocation-context.test.ts
npm run eval:builder -- --resource eval-laptop
```

The controlled UI test uses the real shipped assembly, model adapters, native
code, authoring tools, SQLite, HTTP API and Conversation client. Only inference
is scripted. It covers creation, independent review, selection, revision, old
instances, removal and restoration. Focused tests cover rejection, stale tests,
scoped complete evidence, visual gaps and classifier capacity failure.

The live API scenario creates and revises `title_helper`, independently invokes
both revisions and reopens the test machine. It uses the common evaluation runner
with a captured source snapshot, isolated state/workspace and full trace. This
small scenario does not establish complex application quality or desktop visual
acceptance. The existing calorie and presentation desktop journeys now invoke
Agent Builder and remain the larger product gates.

The focused `assemblies/agent-builder.yaml` selects OpenRouter Opus 5.5 request
and stream connections with Jev for review. The normal assistant assembly retains
its existing Luna preference and exposes Opus for explicit selection. Model limits,
supported effort levels, modalities and dated prices are catalog-owned; prompts
do not hardcode them. OpenRouter endpoint evidence was checked on 2026-10-01:
<https://openrouter.ai/api/v1/models/anthropic/claude-opus-5.5/endpoints>.

## Findings from live construction

The initial live runs exposed defects that controlled orchestration alone did
not cover. The repairs retain their layer boundaries:

- Anthropic routes rejected root schema combinators in an offered Tool. Their
  dialect now uses a reversible envelope; the original Tool schema and local
  validation remain authoritative.
- Opus emitted arbitrary JSON arguments as strings, including numeric negative
  tests. An exhaustive type union did not fix this on the Anthropic route. The
  dialect reuses the existing explicit JSON-text codec, which preserves numbers,
  strings, arrays, objects, booleans and null without guessing from their text.
- A rejected invocation has no execution ID. Independent observation now retains
  its original start arguments and refusal, alongside actual artifact runs.
- Verifier caveats previously caused unconditional blocking. The semantic
  reviewer now evaluates their relevance, while mechanical missing evidence
  still prevents acceptance. Its decision and reason form one correlated choice.
- Malformed test references request report correction. Earlier observations are
  retained and remain distinct from internal review receipts.
- Native grammar belongs to the implementation guide, not planner guesses.
  Candidate readiness precedes installation; installed membership cannot be a
  circular prerequisite to delivery.
- A later revision plan required an internal TypeError even though correct
  admission rejected the input first. Derived obligations can now return to
  planning while retaining the candidate and unchanged accepted checks. This
  correction does not weaken public input validation or a user's explicit goal.
- A delivery-readiness check could not see earlier successful obligations.
  Review inputs now include their exact current subjects and recorded verdicts,
  preserving the distinction between verified candidate and installed revision.
- A fixed Tool-name list rejected inspection as independent observation and
  caused an unnecessary test invocation. Recorded terminal observations now
  reach semantic review regardless of Tool name; exact test identities and
  screenshot requirements remain enforced. A call status alone proves no effect.
- Internal stage counts were labeled as attempts in the conversation result.
  The result now reports acceptance and delivery without that misleading counter.
  Selection journal positions remain concurrency identities, not release labels.

The controlled tests exercise these boundaries separately from live task quality.

## Verification on 2026-10-01

`npm run check` passed 916 tests. Two successive live API trials passed on
adjacent revisions: `berry-eval-bchl95` in 255,692 ms and `berry-eval-tVIaZP`
in 229,076 ms. The latter includes the observation and result-report corrections.
Both verified construction, installation, revision of the same selected entry,
unchanged behavior of the old preparation and reopening the machine.

The final trial retained 147 calls, including two corrected authoring errors:
an unquoted colon in YAML and inspection by an agent name instead of an exact
root/execution ID. All eight Jev decisions accepted their scoped obligations.
The inspection-only delivery check completed without a synthetic test invocation.
These are product-scenario successes, not claims of an error-free trajectory.

The final Windows build passed the isolated conversation/restart scenario in
`berry-eval-5KKrOW`. It checks opening Agent Builder and a visible greeting;
it does not check construction inside the desktop or a generated application.
The new builder has not yet passed the AI presentation-editor product scenario.
Source preservation across arbitrary revisions and model review quality remain
bounded by the actual complete material supplied to each declared obligation;
these small text-operation trials do not establish general application quality.

## Authoring and presentation repair (2026-10-01)

The complete Opus desktop presentation trial `/tmp/berry-eval-OXhOhf` stopped
without product acceptance. The full retained trajectory contained one recovered
build refusal (unsupported schema keywords/selection syntax), then a complete
source-review input of 69,219 bytes against a 64,000-byte admission limit. The
candidate's server also sent `frame-ancestors 'self'`, which Chromium correctly
refused in Berry's cross-origin workspace. The worker stopped the probe and
deleted its test data before returning, leaving no service for the verifier.
A successful direct API probe was not an embedded UI witness.

The mandatory authoring reference now uses `env.native.format`, supplied by the
native implementation with field inventories shared by admission. Planner,
implementer and verifier receive it inline; they also receive the actual granted
Tool definitions through `env.machine.tools`, alongside `env.machine.models`.
Both snapshots are explicit preparation data and change only used binding
identities. They grant no call authority. Compilable examples are checked as
real source closures, with executable witnesses for code/call semantics.
Model adapters may expose credential-free `admission` metadata; the Jev adapter
reports its real request/question byte estimates using the same capacity helper
as inference admission. These are planning constraints, not provider token usage.

A typed review-capacity refusal returns to planning with exact diagnostics and
retained artifacts. Meaningful complete obligations may be reorganized; no source
is summarized, truncated or accepted by unrelated partial verdicts. An unchanged
rejected subject is not dispatched again. Existing valid observations and completed
effects remain retained. Shared goal/context data appears once in a review request
instead of being duplicated in every earlier acceptance record. Source and runtime
integration still require independent coverage. Indivisible oversized reviews
remain explicitly blocked.

The application guide states embedded frame policy, service availability and
receipt/outcome contracts. Current candidate services and test evidence remain
available for the independent verifier. Desktop frame failures are reported by
Chromium to the exact owning client view and shown by the shared SiteView with
retry; no CSP or sandbox bypass is introduced. The controlled Windows scenario
`evals/scenarios/embedded-interface.ts` checks rejection and recovery through the
real ServicePane. Its result is separate from the live product gate.

The revised `npm run check` passed 923 tests. The actual Windows frame witness
passed in `berry-eval-9fkm4z` and again after the shared client styling/retry update
in `berry-eval-3G0PKt`. Both exercised Chromium refusal followed by correction of
the server's frame policy and successful rendering in the same ServicePane.

## Full presentation trace GJ0gMs (2026-10-01)

The isolated Opus 5.5 + Jev trial `berry-eval-GJ0gMs` ended with an evaluator
transport error after 2,299,799 ms. It retained 4,142 events, 396 calls, 9 failed
calls and 2 unfinished calls. Reported usage was 8,867,232 input and 197,040 output
tokens; reasoning is part of output and must not be added again. The application
rendered its first creation path, but AI revision/export and final acceptance
were not completed. This trial is a product failure, not a completed application.

| Finding | Repair and boundary |
| --- | --- |
| Full descendant calls fetched every two seconds; a single fetch exception ended the journey. The subsequent full History export succeeded. | Observe the fixed conversation frame while waiting. Shared API reads have bounded retries under one allowance; writes retain explicit receipt semantics. Record transport code and route. The old trace lacks the underlying socket cause. |
| Deployment source scope recopied the entire app: 95,896 bytes against 64,000. | Validate unique source/resource ownership per root. Shared use is a dependency; identity-only packaging does not own all source again. Correct the report before source review, without rebuilding bytes. |
| An integration review accumulated 103,175 bytes of observations. Replanning forgot earlier completed tests. | Retain exact verifier subjects/receipts and reports. Reuse complete recorded observations on the same candidate; validate references and retain associated failures. The classifier still refuses an indivisible oversized input. |
| Incorrect report identities could discard the original call receipts while requesting correction. | Keep raw recorded observations independently of report validation. A report error cannot erase a completed effect or its identity. |
| The implementer tried to inspect sibling reviews for explanations. | Preserve narrow inspection authority. Planning instructions require independently decidable obligations, so the rejected requirement identifies an actionable criterion. No free-form feedback generator is introduced. |
| A verifier tried load on another artifact's internal blob hash twice. | Runtime material supplies the exact prepared inspection target instead of presenting its internal content graph as a read capability. load's refusal explains the authority boundary. |
| Browser references expired after an asynchronous DOM replacement. | Keep refusal rather than retargeting a mutation. Use fresh snapshots or known selectors. Automatic post-action snapshots explicitly report depth 5; full and targeted observations remain available. |
| One OpenRouter connection failure recovered. | Existing recorded model retry handled it. No extra SDK retry, model substitution or replay of completed effects was added. |

The retained observation index belongs to the Agent Builder composition. It is
not another machine history, execution owner or authority system. Review selection
uses whole recorded calls, not arbitrary text excerpts or generated summaries.
Original History remains complete. Selected evidence still needs semantic coverage
and explicit integration checks; passing a local obligation does not accept the app.

The transport change also makes the existing HTTP response deadline observable:
an unstarted response returns 504 with a read/uncertain-write diagnostic, rather
than only destroying the socket. Late completion cannot send a second response.
This does not establish the original fetch failure's unrecorded root cause.

After these repairs, `npm run check` passed 931 tests, including the new read
retry/cancellation, response-timeout, ownership and observation-retention
witnesses. The Windows desktop was rebuilt. Isolated `desktop-smoke` passed in
`berry-eval-r4JSxz` (message delivery, separate instance window, drafts and both
download paths); `embedded-interface` passed in `berry-eval-JliI5y` (visible frame
refusal and recovery after correcting the server policy). These use controlled
resources and do not establish completion of the live presentation-editor goal.
At the user's request, work stops after this verification and awaits further
input. A new full Opus + Jev presentation trial has not been run on this revision.
