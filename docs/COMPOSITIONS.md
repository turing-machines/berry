# Finite model compositions

Status: two code-owned application examples implemented and verified on small
deterministic and real-provider cases. Broader task quality is not established.
Date: 2026-09-25.

These examples exercise existing Classification, Generation, Tool and Step
contracts. They introduce no machine interaction protocol or fixed Control
sequence. Machine ports must serve models, tools, people and external harnesses
according to their interaction lifecycle, independently of Jev or any provider.
The separate [port contract](PORTS.md) now implements bounded text/JSON input
and intermediate output. These examples remain finite compositions; provider
streams and resumable external sessions need their own integrations.

## Vocabulary and ownership

Anthropic describes "Routing" and "Evaluator-optimizer" in
[Building effective agents](https://www.anthropic.com/engineering/building-effective-agents).
TypeSafe names its extraction example "SDE cascade" and its retrieval example
"Re-ranking" ([cascade](https://docs.typesafe.ai/cookbooks/sde_cascade),
[reranking](https://docs.typesafe.ai/cookbooks/rerank_typesafe)). These are
application patterns, not additional machine entities.

The examples live in `bundles/decisions/`. Each object owns immutable composition
dependencies and a pure step procedure. Mutable execution state remains in the
machine journal. Every model invocation is a separately recorded outgoing call;
no Tool hides an internal sequence of unrecorded model requests.

Composition injects configured model connections. The examples use the effective
defaults declared on those connections. Their version binds the descriptors,
retrieval target when applicable, and application implementation version.
No provider name, credential, network request, or SDK occurs in the programs.

## Cascade

Input contains a question and its source text. Classification selects a fast or
strong generation connection; low routing confidence selects strong. Generation
answers from the supplied source, then classification assesses support and
completeness. A rejected fast answer permits one new strong generation and a
second assessment. A rejected strong answer terminates unsuccessfully.

This is at most five model calls. Transport failure, refusal, incomplete output,
and unknown external outcome terminate rather than becoming semantic retries.
An accepted result reports the answer, configured generation connection,
generation-attempt count and assessment value. The assessment is a model
judgment, not a correctness guarantee. Thresholds are example policy, not a
general calibration claim.

## Search

A retrieval Tool returns candidate IDs and exact text. The program builds
questions from that committed result: one relevance judgment per candidate and,
when there are at least two candidates, a Choice over the current candidate set.
Code ranks by relevance, breaks ties with Choice probabilities, and supplies at
most two qualifying candidates to generation. The answer must cite only selected
candidate IDs. The result includes the exact selected evidence.

An empty retrieval completes without model calls. A single candidate still
needs a relevance assessment but no invalid one-option Choice. Duplicate IDs,
empty IDs/text, malformed candidates, and more than 100 candidates fail before
classification. The 100-candidate bound is an application workload limit.
No qualifying evidence completes without generation. Relevance thresholds do
not establish semantic recall or precision.

## Verification

Deterministic witnesses cover routing, bounded escalation, dynamic candidates,
empty/single/oversized inputs, malformed responses, permissions and restart.
Real-model evaluations use configured YAML connections, record prepared requests
and outcomes in temporary SQLite files, and report every provider request.
The live retrieval corpus is a small explicitly labeled fixture returned by an
ordinary Tool; it does not claim web, database, or vector-search integration.

Reopening after a committed classifier result must not send that call again.
Changes to a pinned dependency must fail recovery. Cancellation and unknown
outcomes retain the machine's existing meaning. Local contract tests and live
task results must be reported separately.

Run the local witnesses through `npm run check`. Run the paid checks separately:

```sh
npm run test:compositions -- openrouter-jev openrouter-haiku openrouter-sonnet
```

The three arguments are configured classification, fast-generation, and
strong-generation connection IDs from `assemblies/models.yaml`. Their declared
defaults apply. Optional `--case search-many` selects one case. The runner loads
the optional root `.env`, performs cases sequentially, permits at most five
provider attempts per case, and gives each execution a 60-second deadline.
The chosen generation connections currently allow 1,024 output tokens per call.
There are no provider retries. A failed check exits nonzero and retains its
temporary history and report.

Verified on 2026-09-25 with Jev, Haiku and Sonnet through OpenRouter:

| Case | Observed behavior | Provider requests |
| --- | --- | --- |
| Direct lookup | Jev → Haiku → Jev; retained the 45-day fact, assessment 0.97 | 3 |
| Conditional comparison | Jev → Sonnet → Jev; included four durations and the legal-hold exception, assessment 0.92 | 3 |
| Three candidates | Jev selected the audit evidence; Sonnet answered 45 days and cited its ID | 2 |
| One changed candidate | Jev assessed relevance without a Choice; Sonnet answered 64 days with the new ID | 2 |
| Empty retrieval | Completed without inference | 0 |
| Unrelated query | Jev rejected both candidates; no generation | 1 |

All six cases passed in one run, with 11 provider requests. Five cases reopened
SQLite after the classifier result was committed and before it was consumed;
none repeated that request. An independent read of the SQLite commits confirmed
one dispatch, terminal result, and consumption for each call, and checked the
dynamic criteria and exact selected evidence against recorded provider inputs.
Artifacts are local and temporary: `/tmp/berry-compositions-live-B06m78/` contains
`report.json`, six histories, and `independent-journal-check.json`.

Bounded escalation after a deliberately rejected fast answer is covered by
controlled local responses, not by this live run. These examples establish
finite composition and recovery behavior. They do not establish retrieval
quality on a real corpus, calibrated judgments, streaming, external harness
integration, or portability to every model/provider. The native Markdown loader
continues to accept native routines and ordinary host Tools; code Step bindings
are assembled directly, as shown in the live runner.

The subsequent port-regression run on 2026-09-25 passed five of six cases with
11 requests. `cascade-strong` received HTTP 200 for all three requests but Jev
assessed the generated answer at 0.77, below the program's 0.8 threshold; the
composition therefore failed its task check. No threshold was relaxed and the
case was not retried. Routing and generation requests matched the earlier run
exactly. Independent SQLite inspection confirmed one dispatch, accepted result
and consumption per call in all six cases. This is a failed live task evaluation,
not a passing result. Artifacts: `/tmp/berry-compositions-live-JuoCUi/`, including
`report.json` and `independent-journal-check.json`.
