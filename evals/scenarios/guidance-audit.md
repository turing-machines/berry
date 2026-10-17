# Model-facing guidance audit

The 2026-10-01 pass covers authored text that the current Berry implementation
supplies to models: native routine bodies, classification choices, callable
descriptions and parameter annotations, generated authoring guides, runtime
observations, corrective feedback, context/replay notices and renderer catalogs.
The objective is actionable information, not a blanket increase in prompt size.

## Guidance contract

Explain what an input or observation means, the evidence required for the next
decision, the expected output and the repair available when a condition fails.
Name the actual operation, phase, candidate, call, field, version, cursor or
measured limit when that owner has it. Preserve the structured evidence and its
identity; explanatory prose must not replace or abbreviate the original input.
Distinguish refusal before dispatch, accepted pending work, completed effects,
missing observations, stale evidence and an uncertain external outcome.

Model instructions remain in compositions. Machine and adapter text describes
the existing admission, recording and transport contracts; this pass adds no
authority, implicit retries, fallback models, new limits or execution owners.

## Coverage

| Surface | Work performed |
| --- | --- |
| Assistant, task and builder | Expanded output-field meaning, completion criteria, evidence requirements, failure handling and preservation of completed work. |
| Classifiers | Added distinguishing criteria for assistant destinations, task decisions/reasons, builder review, UI selection, support/text topics, urgency, revision and control-flow examples. Existing pattern descriptions were already detailed and retain their meanings. |
| Builder coordination | Added component, requirement, change, prepared-root, execution and cursor facts to mapping and observation failures. Repair guidance distinguishes report correction, new observation and actual implementation changes. |
| Native generation and providers | Added exact routine/model/call and correction-attempt facts; clarified offered Tool names, JSON types and response wrappers, omitted media, budgets, async receipts, interruptions and historical replay. |
| Context | Clarified provenance, preview completeness, partial summary fragments and original-evidence recovery. Capacity feedback includes actual measured sizes and limits without trimming input. |
| Workspace and processes | Clarified file windows, bounded directory listings, version conflicts, atomic edits, process sessions, input writes and output cursors. A directory listing does not advertise nonexistent pagination. |
| State, content and resources | Explained exact key/version usage, closure-scoped addresses, retained content and packaged URI/media decoding. |
| Development, communication and hosting Tools | Clarified build/prepared/execution identities, namespaces/exports, message receipts, subscriptions, service readiness and schedule occurrence status. |
| UI | Structured JSON-render guidance into output, tree/state, actions, publication and verification sections; injected the installed catalog ID/version. Added specific element/binding/event diagnostics, A2UI guidance and user-question field constraints. |
| Browser | Added operation-specific observation guidance and exact preceding-action/call identity when a later observation fails. DOM, pixels, diagnostic text and application effects remain distinct. |
| Reusable authoring and examples | Added a guidance-writing contract to the native authoring reference, clarified environment facts, support/revision/report behavior, code-authored cascade/search criteria and photographed serving assumptions. |

Audited and intentionally preserved: already explicit UI/pattern/reference
guides; exact finite examples such as HELLO/WORLD; constrained fixture prompts;
protocol labels and schema values; third-party component definitions; imported
foreign skill instructions; user content, immutable accepted requests and
historical evidence. Mechanical validation errors whose existing text already
names the rejected constraint do not need a second generic paragraph.

During this pass another workspace author added public-web adapters and their
integration. Their current descriptions already separate snippets, truncated
text, downloaded bytes, native media, metadata and browser-only behavior. Those
changes and dependencies are retained, but are not authored by this audit.
Combined checks exposed two integration defects, corrected without changing
their intended behavior: text-write validation must reject through its existing
Promise, and startup cancellation must be checked immediately after awaiting
credentials, before examining later launch configuration. The server-process
test now waits for child stdio to close before reading failure diagnostics;
its unchanged grant-refusal and journal-preservation assertions remain required.

## Verification

The controlled generation-feedback witness checks that corrective requests carry
the exact routine/model/call context and attempt bound, retain previous results,
and execute a successful external effect only once under both provider adapters.
Existing builder tests cover invalid plans, wrong candidate identities, missing
observations, stale revisions, stopped pagination, unavailable review and capacity
refusal without rebuilding successful work. Schema diagnostics still reject the
same invalid values and avoid exposing submitted secret payloads.

Run the live decision witnesses with (the former combined model-feedback probe
was split by owner on 2026-10-17; routing moved to `thread-routing.ts`):

```sh
npm run eval -- run evals/scenarios/agent-builder/delivery-decisions.ts --resource eval-laptop
npm run eval -- run evals/scenarios/ui-guide-choice.ts --resource eval-laptop
```

It runs the shipped routines through an isolated native machine with Jev.
Twenty-four complete contrasting cases cover ordinary versus new or existing work,
ambiguous/incomplete discovery, plan-only completion, missing verification,
missing authority, uncertain effects, plan acceptance, stale evidence, actual
defects, invalid derived obligations, identity-only assembly acceptance, internal versus explicitly external host-restart ownership, and five UI guide selections. The fixture
contains synthetic observations explicitly for interpreting decisions; it does
not manufacture acceptance evidence for an application. Every outcome and full
History is retained by the ordinary evaluation harness.

The initial run passed 20/20 decisions at
`/tmp/berry-eval-3X1EVs/trials/001`. It reported 34,598 input and 4,634 output
tokens across twenty classification calls. These are observed provider counters,
not an estimate of total project cost or a comparison with the previous prompts.
The planning-flow repair added two complete cases; the follow-up run passed
22/22 at `/tmp/berry-eval-N9RAdC/trials/001`. It reported 39,643 input and 4,798
output tokens across twenty-two classification calls.
Fifty-seven focused controlled tests also passed before the full project check.
Initial full checks exposed assertions tied to old prompt/diagnostic wording;
those expectations were updated while preserving exact payload, receipt,
validation and effect assertions. Unsuccessful check logs remain in
`/tmp/berry-guidance-check.log`, `/tmp/berry-guidance-check-final.log` and
`/tmp/berry-guidance-targeted.log`. The isolated desktop cancellation tests then
passed 9/9 in `/tmp/berry-guidance-desktop.log`.

The final combined `npm run check` passed: UI artifacts built, both TypeScript
checks passed, architecture checks passed, and all 977 tests passed with zero
failures or skips. The complete log is
`/tmp/berry-guidance-check-verified.log`. `git diff --check` passed and the edited
and new project files contained no Cyrillic text.

This is focused regression evidence. There is no before/after randomized study,
claim of universal model reliability, end-to-end Agent Builder quality result or
desktop product acceptance in this audit. More informative feedback must still
fit the selected model's measured admission limits and be evaluated on real tasks.

The routing/flow follow-up passed 24/24 decisions at
`/tmp/berry-eval-aKvETp/trials/001`, with 44,962 reported input and 4,962 output
tokens. The two new cases distinguish an impossible internal host restart from
one explicitly assigned to an external evaluator. Neither case drops the
original requirement or certifies an unobserved restart.
