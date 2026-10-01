# Presentation trial hPC7Dv: planning and candidate flow

Source: `149146ed` on `main`. Trial: `/tmp/berry-eval-hPC7Dv/trials/001`.
The ordinary isolated Windows desktop selected OpenRouter GPT-6 Luna for
generation and Jev for classification. This was not the focused Opus assembly.

The trial ended after 1,101,927 ms with development acceptance false and no
application service. All 102 calls had terminal outcomes: 100 completed and two
failed inspections. History retained 2,246 events in a 61,232,800-byte bundle,
with no evidence gaps. No authored application UI existed to inspect.

The full trajectory contained three planning invocations (924,378 ms total),
five implementation invocations, 15 directory listings, 12 service inspections,
three process probes and one empty build/preparation. There were no file writes,
service starts or browser actions. The 36 generation calls occupied 1,066,183 ms
of aggregate call time; two consumed their full 16,384 output-token allowance
in reasoning and continued through the existing incomplete-response correction.
One schema response omitted `dependsOn` and was corrected through existing
output validation. No provider transport error or Jev capacity refusal occurred.

| Observed behavior | Owner and correction |
| --- | --- |
| The planner interpreted “Plan observation before implementation” as a discovery-only implementation stage. | Builder planning now performs preliminary discovery in its own call. Returned changes produce or reuse real candidates and contain acceptance obligations. |
| First plan had cyclic client/server dependencies; later plans retained an assembly before its implementation dependencies existed. | Plan admission checks dependency availability by change and reports collected structural errors. Instructions distinguish required implementation dependencies from bidirectional communication. |
| Each correction received only the previous error, losing the rejected plan. Stale planning feedback then reached implementation. | Retain the exact rejected proposal for repair, and clear rejected-plan feedback on acceptance. |
| Four reports accurately stated there was no candidate; the coordinator repeatedly demanded one. The fifth prepared an empty composition. | Implementation explicitly reports ready/replan/blocked. Repeated identical invalid mappings return to planning. Candidate dependency admission rejects missing implementation identities. Empty libraries remain valid machine content; they are not substitutes for required application dependencies. |
| Two implementers tried to inspect their own active execution. | Preserve narrow inspection authority. Tool descriptions and refusal explain that execution provenance does not grant self/parent/sibling inspection. |
| A source obligation required directory and runtime observations. Jev returned observe, and the coordinator terminated. | Source scope gaps return to planning with complete material. An unchanged scope cannot be reviewed repeatedly. Runtime observations retain their separate verifier path. |
| Final conversation said it was waiting on a review, although develop had returned done:false. | Conversation instructions distinguish ended work with pending obligations from genuinely pending calls. |
| Missing application delivery was reported as an evaluator exercise error. | Retain the service inventory and report this expected product failure at delivery. Transport or evaluator exceptions still fail as errors. |

Dependency analysis also exposed a related acceptance hole: dependent checks
previously tracked only their directly selected artifacts. They now include
transitive dependency identities, so a changed dependency invalidates a dependent
verdict even if its own root stays unchanged. Identity-only source checks receive
the actual composition descriptor and eligible earlier dependency acceptance.

These repairs are independent of presentation features. They change builder
composition policy, inspection feedback and evaluator diagnostics; they do not
add machine scheduling types, reset histories, truncate review input or weaken
product acceptance. Regression and live scenario outcomes must be recorded
separately; this failed trial does not establish a functioning presentation app.

## Verification before the next product trial

- `npm run check` passed UI generation, both TypeScript checks, architecture
  boundaries and 984 tests. The final source-review support guard was then checked
  with two targeted native execution tests and another successful TypeScript
  check: unchanged incomplete scope stops, while newly accepted dependencies
  allow another review without rebuilding the candidate.
- The live Jev decision evaluation passed all 22 cases at
  `/tmp/berry-eval-N9RAdC/trials/001`, including an invalid discovery-only
  obligation and an identity-only assembly with accepted dependency evidence.
- The Windows distribution was rebuilt. Its isolated desktop smoke passed at
  `/tmp/berry-eval-57Hs9Z/trials/001`: one delivery and provider call, the same
  instance across two windows, and retained HTTP/blob downloads. This uses a
  controlled provider and does not certify presentation-editor quality.

The next full presentation trial must establish whether the builder now produces
and verifies the requested application. No successful product result or speed
improvement is inferred from these regression checks.
