# Presentation trial fFbbED: routing and work before the failure

Source: `b6ffd323` on `main`. Trial: `/tmp/berry-eval-fFbbED/trials/001`.
The isolated Windows desktop used OpenRouter GPT-6 Luna and Jev. The trial ended
after 562,998 ms without a built application or a service to exercise. Its full
30,456,498-byte History retained 1,072 events and 45 calls: 40 completed and five
failed, including the implementing routine. Evidence collection reported no gaps.
The final conversation correctly reported incomplete, ended work.

## Transport failure

Four consecutive generation attempts ended on the existing 30-second first-data
or idle allowance. Berry recorded the original attempt and three exact retries
with its existing backoff. The SDK did not retry; no partial Tool was dispatched.
All four bodies restricted the route to `only: [openai]` and
`allow_fallbacks: false`. The request used ordinary tool choice, not the subset
capability that required this particular pin. Jev did not cause this failure.

Ordinary request/stream Luna connections now permit OpenRouter fallback with
latency preferences. Original pinned connection declarations remain intact for
accepted history and their measured allowed_tools capability. Masks still select
the pinned profile; ordinary generation does not inherit that restriction.
Native retry bodies, budgets, cancellation and publication barriers are unchanged.
Gateway permission does not guarantee a different upstream on each retry.

The adapter previously discarded already received stream identity/routing fields
when reception failed. Failure diagnostics now retain a bounded allowlist of
reported protocol fields, excluding arbitrary provider error bodies, generated
content and unknown extensions. An identity that never arrived remains unknown.

These choices follow OpenRouter's documented
[provider preferences](https://openrouter.ai/docs/guides/routing/provider-selection)
and [router metadata](https://openrouter.ai/docs/guides/features/router-metadata).
The machine does not infer provider identity from exception wording or introduce
a second retry owner.

## Work before the interruption

Planning took approximately 5 minutes 51 seconds. Two responses reached the
16,384 output-token allowance: one exhausted it in reasoning, another ended with
incomplete output. Existing incomplete-response correction eventually obtained
an accepted plan. That plan had six components, five changes and 38 requirements,
including 18 source obligations. Implementation wrote two files before the
transport failures; no build, service or UI result existed to assess.

| Finding | Correction and boundary |
| --- | --- |
| Planning spent its output allowance before returning its structured plan. | The planning routine uses low effort and 32,768 output tokens, with explicit concise planning instructions. This is composition policy, not a core limit change or proof of lower latency. |
| Repeated source obligations anticipated the same components at later revisions. | Plans use stable requirement identities. Existing dependency-aware candidate invalidation determines when the same obligation needs another review. Distinct behavioral criteria remain separate. |
| Planning and implementation repeated preliminary discovery. | An optional discovery handoff preserves observed paths, selected guidance and unavailable operations. It is planning context, never acceptance evidence or authority. |
| Each loaded guide appeared in both the exact Tool outcome and a second full held-content message. | Native presentation avoids adding a second full copy when the exact value already appears in the selected exchanges, messages or completion notices. Held values return when compaction removes that copy. History, schemas and grants stay exact. |
| The plan assigned a whole-host restart to a verifier running in that same host. | Planning/review requires an executable observer with authority. The presentation request explicitly assigns host restart to the outer evaluator, which already performs it. The builder checks its owned service, persistence and restoration configuration; internal acceptance cannot certify the external restart. |

No observed defect is repaired by truncating original inputs, automatically
summarizing classifier evidence, suppressing tool failures or accepting an
unobserved interface. Source checks, independent application behavior and the
external restart gate all remain required at their actual owners.

## Verification

- `npm run check` passed UI builds, both TypeScript checks, architecture checks
  and 988 tests. After the final content-presentation refinement, TypeScript and
  75 focused native/context/configuration/connection tests passed again. Logs:
  `/tmp/berry-routing-check-final.log`, `/tmp/berry-routing-final-types.log`,
  `/tmp/berry-routing-final-content.log`.
- Controlled routing tests cover ordinary fallback permission, unchanged pinned
  masks, exact retry bodies, retained safe failure metadata, and a simulated
  gateway serving the retry through another eligible provider. Existing
  publication, terminal and cancellation barriers remain checked.
- Live Jev passed 24/24 decision cases at `/tmp/berry-eval-aKvETp/trials/001`,
  including both host-restart ownership cases. These are fixture interpretation
  checks, not proof that an authored application works.
- The ordinary live conversation passed at `/tmp/berry-eval-DE0F6k/trials/001`.
  A finite bundle using both new request/stream connections completed real model
  Tool calls and returned the exact expected values at
  `/tmp/berry-eval-1PheYQ/trials/001`. Five generation responses reported OpenAI
  selected and Azure also available. No live outage was induced, so this does
  not prove an actual gateway failover. The request routine proposed the pure
  echo Tool twice despite a once-only instruction; these were distinct model
  decisions, not an adapter retry. The outcome grader did not certify optimality.
- The rebuilt Windows distribution passed the isolated desktop smoke at
  `/tmp/berry-eval-uZkFZM/trials/001`: ordinary delivery, shared-instance windows
  and retained downloads. Its controlled provider checks infrastructure only.

The Windows distribution was rebuilt from the changed sources before the next
product trial. Desktop infrastructure verification and presentation-editor
acceptance remain separate outcomes. No product success or speed improvement
is inferred from these focused checks.
