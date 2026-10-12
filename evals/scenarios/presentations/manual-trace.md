# Manual presentation authoring trace audit

Date: 2026-10-01. Source: the owner's ordinary read-only HTTP API, observed while
the user independently authored Slidecraft Studio. This is separate from the
isolated presentation eval and is not a successful product gate.

The snapshot covers 399 calls, including 181 generation calls, 42 file-edit
calls, 14 builds and 11 preparations. Parent calls were still running. Exact
arguments, results and nested execution outcomes were inspected. The running
machine, services and workspace were neither restarted nor used as test fixtures.
Private snapshots remain outside the repository.

| Evidence | Interpretation and repair |
| --- | --- |
| Two nested create_slides invocations failed with HTTP 400, although their inspection calls completed. | Both sent a strict response grammar containing oneOf over constant layout names. A small independent request using the same schema reproduced invalid_json_schema: oneOf is not permitted. The adapter now lowers constant alternatives exactly to enum for the OpenAI profile, preserving the original output contract and descriptions. The repaired request returned HTTP 200 and valid JSON. |
| Provider diagnostics exposed only HTTP 400. | The typed invalid_json_schema code now produces a safe, actionable diagnostic through the existing HTTP/JSON/SSE normalization. Arbitrary provider text remains excluded. An unchanged permanent failure is not retried. |
| Two edits matched multiple occurrences; separate same-file edits reused one version; a later edit over-escaped its regex fragment. | These are correct refusals. computer.edit_text now permits an ordered atomic batch under one version. Each replacement must still match exactly once. An invalid later edit writes nothing; stale versions cannot overwrite current content. A live Luna request selected the new batch form without promoting optional fields to required fields. |
| A service recipient used an abbreviated hash containing question marks, then a guessed hash, then a package root. Preparation was repeated, and package metadata was changed to create another identity. | Recipient validation now distinguishes malformed addresses from missing exact preparations. Read-only artifact inspection can discover the authorized preparations of an exact content/package root, with a bounded cursor. It never prepares, installs, selects or guesses a target. Builder guidance reuses receipts instead of rebuilding unchanged content. |
| Stream connection failure and later API 502. | Both reached the existing recorded transient retry path and subsequent work continued. No second retry mechanism was introduced. |
| browser.type targeted the chat-history container rather than the message textbox. | The browser refused the action and returned the current snapshot with the correct textbox. This is an agent target-selection error, not grounds to retarget a mutation implicitly. |
| The authored page initially hid its only composer inside the hidden editor. Cached assets obscured revisions. Progress during first-document generation was also hidden. | The builder repaired these application defects. General authoring guidance now requires visible progress/errors in empty states and asset revalidation during iteration. The machine must not infer an application's intended DOM layout. |
| A completed exec returned exitCode:1: the exported ZIP contained no declared slide/note entries. A subsequent probe found zero directory-entry counts despite a populated directory. | Successful Tool transport is not application success. The defect belongs to the authored archive writer; the builder continued repairing it. The independent product journey validates exported document contents and cannot count an enabled export button or a successful HTTP request as a passing export. This snapshot does not establish a final valid PPTX. |

Controlled witnesses live in `tests/openrouter-output.test.ts`,
`tests/workspace-files.test.ts` and `tests/installations.test.ts`. The file witness
checks atomic failure, ambiguity, stale versions, sequencing and mutually exclusive
argument forms. Preparation lookup checks ownership and absence of mutations.
The output witness checks exclusive alternatives, optional properties, unchanged
other routes, exact original validation and both request/stream preparation.

OpenAI's [Structured Outputs contract](https://developers.openai.com/api/docs/guides/structured-outputs)
requires closed required object properties and imposes grammar size limits. These
constraints belong to the adapter. A grammar unavailable for a valid native schema
does not authorize changing the native schema: instructions and ordinary final
validation still apply. There is no provider substitution or hidden repair call.

Build retains immutable content. Preparation records exact machine resources and
grants. Invocation starts accepted work. These are different responsibilities;
their presence does not require every agent to invoke all three separately.
`machine.package.start` already combines preparation and invocation. Service recipients keep
their explicit prepared identity, since connecting a process must not silently
choose new models or grant additional resources.

Validation: `npm run check` passed all 908 tests, both TypeScript projects and
architecture checks. The final preparation pagination addition passed its targeted
witness and another root typecheck. Independent live requests verified the
repaired output grammar and Luna's selection of the atomic edit form. The Windows
desktop was rebuilt separately; the actively running user backend was not replaced.
The isolated full product trial remains a separate result.
