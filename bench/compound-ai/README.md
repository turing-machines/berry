# Compound AI Systems Benchmark (`bench/compound-ai`)

Reproducible Berry Runtime benchmark and standalone Berry package measuring **Compound AI Systems** (System 1 semantic classification + System 2 fast/frontier model cascades) across 150 multi-hop QA tasks (`2WikiMultiHopQA`, `HotpotQA`, `MuSiQue`).

## Package architecture

One self-contained Berry package ([agent/berry.json](agent/berry.json)) declares three native model slots across two providers:

- `fast`: `openai/gpt-6-luna` (`effort: low`) — fast System 2 generator
- `frontier`: `openai/gpt-6.2-sol` (`effort: medium`) — frontier System 2 generator
- `classification`: `openrouter/typesafe/jev-1.14` — System 1 calibrated `noul` classifier (`$0.042/M` input, `$0` output)

Deterministic BM25 passage ranking lives directly inside [agent/main.mjs](agent/main.mjs), so the package runs standalone on any Berry runtime with no external tools or wrapper scripts.

## Quick start: run one session on Berry Runtime

Make sure OpenAI and OpenRouter credentials are configured on your local Berry runtime (`berry runtime models` or `OPENAI_API_KEY` / `OPENROUTER_API_KEY`).

```sh
# 1. Validate the Berry package manifest and entry targets
berry check bench/compound-ai/agent --json

# 2. Run the 3-model cascade on the built-in 2WikiMultiHopQA example
#    ("Which film has the director who died later, The Monkey Talks or Varakatnam?")
berry run bench/compound-ai/agent

# 3. Or run Top-K RAG batch filtering + cascade on your own passages
berry run bench/compound-ai/agent --input '{
  "study": "filter",
  "arm": "filter-cascade",
  "task": {
    "prompt": "Who directed the film whose composer won the 1995 award?",
    "documents": ["Passage 1...", "Passage 2..."]
  }
}'
```

From a source checkout of this repository, substitute `npm run cli --` for `berry`.

## Studies

1. **`cascade` (Agentic Multi-Hop Search):**
   - `fast-fixed`: `gpt-6-luna`, fixed up to 10 BM25 steps.
   - `fast-self-stop`: monolithic `gpt-6-luna` baseline issuing `STOP` or next search query in one call per step (symmetric to `frontier-self-stop`).
   - `fast-jev-stop`: `gpt-6-luna` + `jev-1.14` semantic `while/break` + 1-call 3-predicate verification fan-out.
   - `cascade`: live System 1 + System 2 cascade with early handoff (`fastMaxSteps = 5`) and two-way warm-started escalation (`synthesize` vs `retrieve`) gated by `confidence = min(evidenceComplete, answerGrounded, answerDirect) < τ`.
   - `frontier-self-stop`: monolithic `gpt-6.2-sol` baseline issuing `STOP` or next search query in one call per step.
2. **`filter` (Top-K RAG Pipeline + Negative Control):**
   - `filter-all`: `gpt-6-luna` reading all 10–20 passages.
   - `filter-batch`: single joint `jev-1.14` batch filter across all passages → `gpt-6-luna`.
   - `filter-each`: negative control — isolated 1-document-at-a-time `jev-1.14` calls (breaks cross-document bridges).
   - `filter-cascade`: `filter-batch` → `gpt-6-luna` → `jev-1.14` verification → `gpt-6.2-sol` only when `confidence < τ` (on filtered passages if `evidenceComplete >= τ`, or full recovery on all passages if `evidenceComplete < τ`).
   - `frontier-all`: monolithic `gpt-6.2-sol` reading all 10–20 passages.

## Reproducing the 1,500-session benchmark

The pinned 150-item validation split is included in [data/multihop-150.jsonl](data/multihop-150.jsonl) (see [data/NOTICE.md](data/NOTICE.md) for upstream dataset licenses).

```sh
# 1. Offline unit tests (EM/F1 grading, pricing tiers, AUROC/ECE, McNemar, Pareto sweep)
node --test bench/compound-ai/grade.test.ts

# 2. Inspect configured studies and arms offline
node bench/compound-ai/run.ts --list

# 3. Run Study 2 (Top-K RAG filter + cascade: 750 paired sessions)
node --env-file=.env bench/compound-ai/run.ts \
  --out .tmp/compound-ai/full-filter \
  --studies filter --workers 4 --budget-usd 2.00 --tau 0.70 --stop-tau 0.50

# 4. Run Study 1 (Agentic multi-hop search cascade: 750 paired sessions)
node --env-file=.env bench/compound-ai/run.ts \
  --out .tmp/compound-ai/full-cascade \
  --studies cascade --workers 4 --fast-max-steps 5 --budget-usd 2.00 --tau 0.70 --stop-tau 0.50

# 5. Generate Markdown, CSV and interactive SVG HTML report from Berry History + receipts
node bench/compound-ai/report.ts \
  --runs .tmp/compound-ai/full-cascade \
  --runs .tmp/compound-ai/full-filter \
  --out .tmp/compound-ai/report
```

## Accounting provenance

- **OpenRouter `typesafe/jev-1.14`:** actual billed USD recorded by Berry's `openModelAllowance` (`receipts.json`).
- **OpenAI generators:** exact per-call `inputTokens`, `cachedTokens`, `outputTokens` and `reasoningTokens` read directly from Berry's durable `runtime.sqlite` History via `HostStorage.inspectStopped(...)`. When executed on a ChatGPT OAuth connection, OpenAI USD is explicitly reported as **API-equivalent USD** using published OpenAI Standard API list prices (`gpt-6-luna`: `$0.10/$0.01/$0.50` per 1M `<272K`, `$0.20/$0.02/$0.75` `>=272K`; `gpt-6.2-sol`: `$2.00/$0.20/$10.00` per 1M `<272K`, `$4.00/$0.40/$15.00` `>=272K`).
