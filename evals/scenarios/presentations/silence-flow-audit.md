# Presentation trial 8qEOZr: silence and retained partial work

Source: `c9bb3e68` on `main`. Trial: `/tmp/berry-eval-8qEOZr/trials/001`.
The isolated Windows desktop used ordinary routed GPT-6 Luna generation and Jev.
It finalized unsuccessfully after 375,665 ms, with 761 events, 12 executions and
60 calls (55 completed, five failed). This was a recorded failure, not a crash.
The complete trace was reviewed through its final conversation response.

## Reception failure

Four generation attempts ended at the 30-second idle allowance. Their exact
requests already permitted gateway fallback, but reported OpenAI on every attempt.
OpenRouter generation statistics marked them as cancelled, with no final provider
finish reason. These observations do not establish an upstream server error.
The last response reported only OpenAI available within the selected filters.
Fallback permission cannot guarantee an alternate provider or make a local abort
look like an upstream failure.

An isolated single-attempt replay retained the first failed prepared body and
changed only its explicit transport allowance to 120 seconds. It completed in
55,897 ms at `/tmp/berry-eval-eMtjYZ/trials/001`, again through OpenAI. There was a
roughly 45-second gap between meaningful model observations while transport
heartbeats continued. Buffered Tool calls arrived afterward. The diagnostic
retained all proposals and executed none of them. This establishes that a
30-second silence policy can abort valid work on this input; it does not prove
that every earlier cancelled request would have finished or prove live failover.

The ordinary Luna stream catalog profile now declares 120 seconds to first data
and between meaningful chunks through the existing generic settings contract.
There is no model-specific adapter branch, heartbeat renewal, hidden retry,
deadline reset, rewritten historical request or forced provider substitution.
The injected-clock regression covers both a 45-second gap that completes once
and a genuine 120-second stall that enters the existing recorded retry policy.

## Full trajectory

| Observation | Repair |
| --- | --- |
| Planning took about 95 seconds, compared with 351 seconds in the preceding trial. | The earlier effort/output changes did produce an accepted plan sooner in this run. A single trial is not a general speed guarantee. |
| Four rephrased pattern selections returned the same overview. Planning also inspected an empty download directory and ran a placeholder command. | Planning now follows actual overview references and requires a discovery question relevant to a component contract or check. No private call limit was added. |
| The initial plan omitted required `dependsOn` fields. Local output validation obtained a correction, but its discovery text corrupted a guide hash. | The planner is reminded to complete required fields and preserve exact observed identifiers. Implementation loads the actual granted guide references rather than treating prose hashes as authority. Admission stays strict. |
| Implementation repeated some already completed discovery. | The retained discovery handoff remains the source of known facts; revised guidance identifies what further discovery must resolve. |
| Four source writes completed before inference failed. No build, prepared candidate, service or UI existed yet. | Failed stages now retain their admission receipt before waiting for the outcome. The coordinator reopens that exact child and returns an inventory of recorded non-inference calls beside its failure. Full inputs and outcomes stay in History. No effects are replayed for observation. |
| The final conversation claimed that no output or artifacts had been created. | The conversation explicitly distinguishes a missing candidate report from an empty workspace. If observation fails, that failure is retained; absence of observation cannot become a claim of no effects. |
| Unbuilt source used nested JavaScript access for a dotted Tool name and invented an underscore alias. | Shared native guidance explains literal keys, bracket access and declaration-based resolution. Controlled composition execution covers qualified cross-namespace calls and existing short sibling calls. |

The retained plan has six components, three changes and fourteen requirements.
It still needs live verification of useful change granularity and correct review
scope once implementation can reach its first candidate. No UI success, source
acceptance or application readiness can be inferred from this failed trial.

## Verification

Focused builder, namespace and routing regressions passed 57/57. In particular,
a real native implementing child completed an effect and then failed before
returning any candidate. The coordinator retained both call identities and exact
failure, observed the original execution and performed the effect only once.
The standalone live reception result is separate from the presentation product
gate.

- `npm run check` passed both TypeScript checks, architecture checks, UI builds
  and 991 tests (`/tmp/berry-trace-fix-check.log`).
- The Windows distribution was rebuilt from the changed sources without
  deploying to or restarting the user's machine
  (`/tmp/berry-trace-fix-desktop-build.log`).
- The rebuilt distribution passed the isolated desktop smoke at
  `/tmp/berry-eval-1QR9oW/trials/001`. This is controlled infrastructure evidence,
  separate from the live presentation-editor journey.
- The original unsuccessful product trial and the standalone diagnostic inputs
  and outputs remain retained. A fresh full product trial follows the commit;
  no product pass is claimed here.
