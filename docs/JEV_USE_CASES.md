# Jev use cases and Berry coverage

Date: 2026-09-25. Berry code reviewed at
`cda24c36dea807b709a3e3a6a6c6fd27c2f4af3b`.

Status: research and implementation-gap review, not a new execution contract.
The examples below do not authorize adding domain behavior to Control.

Implementation follow-up: [finite compositions](COMPOSITIONS.md) now verify the
classifier-led cascade and dynamic candidate-selection witnesses. The review
below remains scoped to the commit named above; the follow-up distinguishes
newly implemented behavior and live results from the remaining gaps.
The later [port slice](PORTS.md) adds running input and intermediate text/JSON
output with lifecycle witnesses; the historical gap table below is not a claim
that those mechanisms are still absent. Production harness/media integrations
remain outside that slice.

## Scope and evidence

The search covered public X posts, GitHub repositories, and TypeSafe's own
worked examples. Discovery used web search, [usejev.dev](https://usejev.dev/)
and its [public source index](https://github.com/Rassl/usejev), plus other public
roundups. Conclusions below cite the originating posts, repositories, or vendor
documentation rather than treating a roundup as implementation evidence.

- Queried 75 distinct real X post URLs. X's public oEmbed endpoint returned
  author and post content for 71; four returned HTTP 404. Some long posts expose
  only a truncated excerpt. Those excerpts establish only what is visible;
  videos, hidden continuations, and claimed measurements were not reproduced.
- Reviewed README material from 20 GitHub repositories. Selected implementation
  files were also inspected, identified below. Third-party projects were not
  installed or executed. A source review establishes a mechanism, not runtime
  correctness, adoption, safety, or measured performance.
- Read relevant official TypeSafe patterns and cookbooks separately. A vendor
  worked example is not evidence of an independent production deployment.

This is a bounded inventory, not an exhaustive census of X or GitHub. The X
appendix retains related benchmarks and speculative posts so they are not
silently counted as working applications. Different posts can describe the same
project. Repository names do not establish vendor affiliation: for example,
[TypeSafeAI/jev-harness explicitly identifies itself as independent community work](https://github.com/TypeSafeAI/jev-harness).

## What the examples ask the machine to express

The recurring compositions are:

1. State → several Jev questions → exact code → result or action.
2. Jev → select an LLM or tool → run it → Jev checks the evidence.
3. LLM proposes candidates → Jev ranks or verifies → code selects the next step.
4. Observe a changing environment → derive current choices → Jev → act → observe.
5. Retrieve candidates → Jev filters/ranks → LLM receives selected evidence.
6. Observe a running external agent → Jev assesses → code continues, steers,
   stops, or escalates it.

These are application compositions. The machine must expose enough information,
call lifecycle, and IO behavior to run them without prescribing their sequence.

In particular, a classifier must remain callable without a preceding LLM.
Several questions about one state can share one request. TypeSafe documents this
as [speculative fan-out](https://docs.typesafe.ai/patterns/fan-out): code uses
the answers relevant to the selected branch. Independent answers are not a
guarantee of a mutually consistent plan.

## Use-case map

Coverage labels describe the reviewed Berry implementation:

- **Composition:** its finite-call contracts can express the pattern with code
  and model bindings. The complete application is not shipped or verified.
- **Native gap:** machine primitives exist, but the current native routine
  runner/composer lacks a convenient or complete way to express the behavior.
- **IO gap:** a required environment adapter or interaction lifecycle is missing.

These labels can overlap. None means that a domain's accuracy or throughput has
been established.

| Use case | Primary example | Required composition | Berry assessment |
| --- | --- | --- | --- |
| Support, email, document and product triage | [Support tickets](https://x.com/adil_kadival/status/2101297611764589008), [email](https://x.com/zohaibtanwir/status/2101897187970171176), [Omni product classification](https://x.com/drinkzima/status/2102873535563903093) | Fixed questions → labels, urgency and probabilities → code routes | Composition. The support bundle already demonstrates a narrower LLM → Jev → answer path; inbox/product adapters and domain evals are absent. |
| Multi-source event routing | [Gmail/Typeform/Slack/Discord/X triggers](https://x.com/KaranVaidya6/status/2102805078210126021), [Discord intent routing](https://x.com/twid/status/2101642632837366105) | Incoming event → Jev → selected specialist/tool | Composition plus IO gap for those sources. Starting a finite execution per received event is simpler than durable ongoing input. |
| Model and effort routing | [jev-router](https://github.com/gargpratyush/jev-router), [jev-harness-router](https://github.com/JoacoMarc/jev-harness-router), [effort router](https://x.com/eSaadster/status/2103170550356906180) | Jev judgments → code chooses configured model/settings | Native gap. Preset branches can be composed in code; native routines pin their model/settings at composition. Prices do not implement a cost optimizer. |
| Tool and instruction selection | [dsh-jev](https://github.com/buberlo/dsh-jev), [jev-harness-router](https://github.com/JoacoMarc/jev-harness-router) | Score available capabilities → expose a subset or suggest an instruction | Native gap. Offered tools are fixed in a native composition. Selection cannot grant additional authority. |
| Cheap extraction with escalation | [Official SDE cascade](https://docs.typesafe.ai/cookbooks/sde_cascade) | Small LLM extracts → Jev checks fields → code escalates to stronger LLM when needed | Composition; no shipped cascade or task-quality evaluation. |
| Claims, citations, and completion verification | [jev-mcp](https://github.com/jkudish/jev-mcp), [citation cookbook](https://docs.typesafe.ai/cookbooks/citation_check) | Exact quote check → Jev compares claim and source → accept/review/repair | Composition; a typed verdict is evidence, not proof that the claim is true. |
| Code review, release gating, and Git mining | [jev-review](https://github.com/devagrawal09/jev-review), [commit-miner](https://github.com/devanshbatham/commit-miner), [shipit-gate post](https://x.com/thecoderpanda/status/2101657665835249905) | Diff/files → screen → inspect selected evidence → score → report/route | Composition plus Git/files adapters. No such application is currently installed. |
| Supervision of an active coding worker | [Foreman](https://github.com/thruwire/foreman) | Worker runs while observer assesses progress; code steers/stops/verifies | IO/lifecycle gap. A Tool currently returns one terminal promise; there is no machine progress-input/steering contract. |
| Loop detection and pre-action assessment | [pi-jev-harness](https://github.com/MoonTory/pi-jev-harness), [dsh-jev](https://github.com/buberlo/dsh-jev) | Proposed action/history → Jev → code permits, holds, or changes approach | Composition for a code-owned loop; native gap for inserting recorded assessment before every proposed native tool call. Model judgment does not replace permissions. |
| Retrieval reranking | [Pinecone post](https://x.com/pinecone/status/2101687938811650339), [document-ranking post](https://x.com/PositiveGamma/status/2101282618193117252) | Search produces candidates → Jev scores → code sorts → optional LLM answer | Composition plus retrieval adapters. Preserve candidate identity and distributions. |
| Semantic find in email, pages, books, and code | [Gmail](https://x.com/dabit3/status/2100960281769738433), [Senseek](https://x.com/xinqiliu888/status/2101678651062497369), [books](https://x.com/trevin/status/2102508419504914876), [sgrep](https://x.com/m_lagnajit09/status/2101661460598587509) | Candidate extraction → semantic selection → return exact source | Composition. Search/index/browser interfaces are application integrations. |
| Hierarchical search and multiple paths | [Blink](https://github.com/ellipsis-dev/blink), [official hierarchy cookbook](https://docs.typesafe.ai/cookbooks/hierarchical_classification) | Inspect a node → generate its children as choices → retain/explore paths | Dynamic questions are supported by the model contract, but not by static native questions. Code composition can express the loop and parallel branches. |
| Selective context editing | [Compaction post](https://x.com/tamarajtran/status/2100694549362553153), [Pi result trimming](https://github.com/MoonTory/pi-jev-harness) | Jev scores completed evidence → retain/drop/shorten selected parts | Native gap. Current Context selects a suffix and optional summary, not arbitrary fragments or partial tool payloads. |
| Long-term memory selection | [jev-memory](https://github.com/NicolasMontone/jev-memory), [Claude Code memory gate](https://x.com/jetwaniavinash/status/2103088357077328290) | Judge whether to store; rank retrieval; judge staleness | Composition, but no shipped semantic memory application. Application retention must be distinguished from authoritative history. |
| Browser actions with occasional text generation | [browser-use/jev-ultrafast](https://github.com/browser-use/jev-ultrafast) | DOM → current action/target choices → Jev → execute; LLM supplies free text only when needed | Composition plus browser IO and native dynamic-question gaps. The linked flight example searches; it does not establish completed booking. |
| Desktop/mobile UI control | [typesafe-computer-use](https://github.com/awlevin/typesafe-computer-use), [app-testing report](https://x.com/jevwatch/status/2101590528622277079) | OCR/accessibility → choices → click/type → fresh observation | IO gap. The app-testing post is a secondary report; computer-use source supplies stronger evidence. |
| DOM/feed filtering and moderation | [Unclutter](https://github.com/kitze/unclutter), [feed filtering](https://x.com/suvsahoo05/status/2101775730761974234), [comment moderation](https://x.com/Chrisondesk/status/2101894289475485849) | Content candidates → per-item decisions → code hides/routes | Composition plus application adapters. Continuous DOM/feed observation needs an explicit lifecycle. |
| Voice-driven action and addressee detection | [jev-voice-browser](https://github.com/moritzkremb/jev-voice-browser), [always-on assistant post](https://x.com/ashutoshpuro97/status/2101660362882085299) | Partial ASR → Jev intent/target/completeness → act/wait/ignore/confirm | IO/lifecycle gap: partial input, corrections, cancellation, and stale observations. Jev receives text/state in the inspected implementation. |
| Sponsor-segment skipping and voice/whiteboard assistance | [Sponsor skipper](https://x.com/tdinh_me/status/2100793777103466615), [interviewer](https://x.com/k0nOO/status/2103169003376062595) | Media-derived observations → classification → playback/interview action | IO gap. These posts do not establish a native audio/image Jev API. The interviewer post is only partially exposed. |
| Games and simulation control | [Mario](https://github.com/fhshaik/typesafe-mario), [Flappy Bird](https://x.com/prozpect_/status/2101575998743695825), [ant colony](https://x.com/gkvoelkl/status/2102719563573989397) | Structured state → legal actions → Jev → advance environment | Composition for bounded finite observations; environment adapters and cadence measurements are absent. |
| Robotics simulation | [jev-drone](https://github.com/RomanSlack/jev-drone), [MuJoCo robot post](https://x.com/runzhuotao/status/2101494136717418988) | Perception → judgments → exact controller with independent constraints | IO/timing gap. Simulator evidence does not establish real-world robotics capability. |
| Market decisions and disclosure sentiment | [jev-trader](https://github.com/jarrodwatts/jev-trader), [Claude + Jev filings](https://x.com/yanoshin_jp/status/2101619711977074727) | Market/filing data → judgments → code policy | Finite sentiment is composition; continuous trading adds IO, freshness, effect reconciliation, and timing. No profitability claim is verified. |
| Semantic spreadsheets and SQL | [Predictive spreadsheet](https://x.com/dabit3/status/2100780008193020049), [DuckDB UDF](https://x.com/smhumair/status/2101676418040266818) | Column/query criteria → score rows → exact aggregation | Composition plus UI/database adapters; bulk throughput is unverified. |
| Leads, recommendations, and review queues | [Lead scoring](https://x.com/ChannelJuanNews/status/2101198221280469340), [snacks](https://x.com/nikunj/status/2101006585481073093), [application screening](https://x.com/tryAlanAI/status/2102436466723025095) | Multi-criteria scoring → ranking → automated or human next step | Composition; durable human-input/resumption is a lifecycle gap. Outcomes and domain suitability are unverified. |
| Policy, phishing, and biomedical text screening | [Listing policy](https://x.com/tokifyi/status/2101555687264485480), [scam-email classifier](https://x.com/dannylivshits/status/2102252669784260769), [literature screening](https://x.com/Paiky16/status/2101628198928982219) | Supplied evidence → narrow questions → review flags | Composition only; no legal, security, or medical correctness follows from interface coverage. |
| Exact-value extraction and entity alignment | [Extraction cookbook](https://docs.typesafe.ai/cookbooks/pre_parsed_value_extraction_cookbook), [entity alignment](https://docs.typesafe.ai/cookbooks/entity_alignment) | Code finds candidates → Jev selects/matches → code copies or links | Composition; dynamic candidate questions and explicit no-match handling are needed. |
| Text or music assembled from decisions | [JevSpeak](https://x.com/LuigiProof/status/2101308840629444648), [music playground](https://github.com/wustep/jev-playground), [structure recovery](https://docs.typesafe.ai/cookbooks/autoformat) | Typed choices → deterministic renderer | Composition plus renderers. This does not turn Jev into a general text/audio generator. |
| Automated feature discovery | [Official autoresearch cookbook](https://docs.typesafe.ai/cookbooks/autoresearch_feature_discovery) | LLM proposes questions → Jev creates numeric features → code trains/evaluates → repeat | Composition with dynamic questions and training tools; no new control-unit model class is implied. |
| Trace assessment | [Agent X-Ray](https://x.com/0xMorlex/status/2101676757082341786) | Recorded trace → assessment → proposed improvements | Composition over authorized trace input; repair quality is not verified by the post. |
| Harness interoperability | [Jev MCP](https://github.com/jkudish/jev-mcp), [ai-cli post](https://x.com/ctatedev/status/2100584917092409479), [Elixir integration](https://github.com/dannote/jev) | Typed decisions exposed through an existing harness/protocol | IO/adapter gap for MCP and external harnesses. Native tool shape alone is not protocol support. |

## GitHub evidence inspected

All links were fetched during this review. Branches are moving references;
findings are dated observations. “Source” means the named implementation path
was inspected, not that the whole repository was audited or run.

| Repository | Mechanism and evidence |
| --- | --- |
| [browser-use/jev-ultrafast](https://github.com/browser-use/jev-ultrafast) | Source: `jev_ultrafast/model.py` builds current operation/target questions; `browser.py` checks observed targets before acting. Small text-generator fallback. |
| [awlevin/typesafe-computer-use](https://github.com/awlevin/typesafe-computer-use) | README and selected `decide.py`/`runner.py`: OCR/accessibility selection, writer handoff, verification and user-guidance paths. |
| [thruwire/foreman](https://github.com/thruwire/foreman) | Source: `src/foreman/runtime.py` starts worker tasks while independently assessing queued observations and applying interventions. |
| [devagrawal09/jev-review](https://github.com/devagrawal09/jev-review) | Source: `src/review/workflow.ts` screens files, ranks signals, profiles candidates, follows selected findings with bounded concurrency. |
| [gargpratyush/jev-router](https://github.com/gargpratyush/jev-router) | README: proxy integration selects a tier for a fresh user turn in the real CLI, not every individual tool call. |
| [ellipsis-dev/blink](https://github.com/ellipsis-dev/blink) | Source: `src/search.ts` turns current directory entries into Choice candidates and returns their probability distribution for traversal. |
| [fhshaik/typesafe-mario](https://github.com/fhshaik/typesafe-mario) | README and selected `policy.py`/`runner.py`: emulator-derived structured state; action Choice with jump Noul and danger Score. |
| [jarrodwatts/jev-trader](https://github.com/jarrodwatts/jev-trader) | README: market-block decisions and orders; default model is a mock heuristic, with separate explicit Jev and live-order configuration. |
| [jkudish/jev-mcp](https://github.com/jkudish/jev-mcp) | Source: `src/index.ts` registers judgment tools, builds per-claim questions, and uses a TypeSafe provider. README also covers extraction, reranking and release gates. |
| [kitze/unclutter](https://github.com/kitze/unclutter) | README: classify bounded DOM candidates, hide reversibly, reuse saved templates, discard stale responses. |
| [devanshbatham/commit-miner](https://github.com/devanshbatham/commit-miner) | README: classify Git diffs/messages for bug fixes, security changes/CWEs, and change categories; save scans and export reports. |
| [RomanSlack/jev-drone](https://github.com/RomanSlack/jev-drone) | README: simulation with camera-derived JSON, judgment layer and deterministic controller/veto. Describes incomplete experiments and timing caveats. |
| [NicolasMontone/jev-memory](https://github.com/NicolasMontone/jev-memory) | Source: `src/memory.ts` exposes remember/select/compact; README describes verbatim storage and budget-based retrieval. Selection can still omit important evidence. |
| [moritzkremb/jev-voice-browser](https://github.com/moritzkremb/jev-voice-browser) | Source: `src/policy.js` combines intent, target, completeness, correction and confirmation judgments; README describes partial speech transport. |
| [JoacoMarc/jev-harness-router](https://github.com/JoacoMarc/jev-harness-router) | Source: `src/policy.ts` owns routing thresholds/distribution interpretation; README separates model/effort, tool and instruction decisions. |
| [buberlo/dsh-jev](https://github.com/buberlo/dsh-jev) | README: model routing, tool restriction, call assessment and instruction hints in an external harness. Mock/shadow examples are explicitly distinguished from live runs. |
| [wustep/jev-playground](https://github.com/wustep/jev-playground) | README: music enums rendered into notes/audio/MIDI. Some other demos are explicitly offline stubs; they are not counted as live Jev applications. |
| [TypeSafeAI/jev-harness](https://github.com/TypeSafeAI/jev-harness) | README: community proposal-review experiment and dynamic tool-context comparison. It does not execute proposed patches; mock benchmark results are labeled. |
| [MoonTory/pi-jev-harness](https://github.com/MoonTory/pi-jev-harness) | Source: `tools.ts` assesses repeated calls, requests confirmation and trims tool output. README also covers prefetch and optional tool selection. |
| [dannote/jev](https://github.com/dannote/jev) | README and introduction: typed question/answer integration with OTP processes; routing and recursion expressed in application code. |

The official cookbooks add mechanisms not clearly established by the retrieved X
excerpts: [parallel questions](https://docs.typesafe.ai/cookbooks/parallel_questions),
[confidence routing](https://docs.typesafe.ai/patterns/confidence-routing), and
[composite scoring](https://docs.typesafe.ai/patterns/composite-scoring), alongside
the extraction, hierarchy, citation, alignment, formatting, cascade and feature
discovery examples in the table.

## Berry: implemented, demonstrated, and missing

The review checked machine contracts, native parsing/composition/execution,
model adapters, host-facing Machine methods, context selection, bundles, and
tests. Absence statements below are scoped to those reviewed root paths as of
2026-09-25; they do not describe the protected legacy tree.

### Existing foundation

- [Classification](../machine/models/classification.ts) accepts arbitrary JSON
  state and named Noul/Choice/Score questions per request. It preserves complete
  distributions and validates answers against the requested choices. Several
  question types can share one call. Dynamic questions already fit this boundary.
- [Step](../machine/control/step.ts) permits several outgoing calls and records
  state/results. Code can implement branching, repeated assessment and bounded
  parallel work; [Control](../machine/control/control.ts) owns admission and
  call limits. Those mechanisms do not require an LLM to choose each transition.
- [Native routines](../routines/routine.ts) can invoke classification children
  and other generation routines. They submit whole tool-call batches through
  Control's common parallel call path and wait for every result before generation.
- [Context](../machine/context/context.ts) preserves original completed exchanges
  while selecting a suffix with an optional summary. Selection does not rewrite
  authoritative history. See [the exact contract](CONTEXT.md).
- [ModelCatalog](../machine/models/catalog.ts) stores settings, capabilities,
  preference and prices. It resolves compatible configured connections, not an
  automatically cheapest or most competent model.

Earlier live reports were re-read for this research; no new live inference was
run. The 2026-09-25 report `berry-models-live-0xIk27/report.json` in the temporary
directory records successful Noul/Choice/Score and generation → Jev → reopen →
generation cases, including Haiku and Sonnet through OpenRouter. The same report
contains two Haiku instruction-following failures; it is not an all-green
behavioral portability result. The later `berry-models-live-u21LYJ/report.json`
records Sonnet passing context-summary continuation and Haiku failing its exact
answer assertion. These temporary reports are local evidence, not durable CI
artifacts. Reproducible scenarios live in [models-live.ts](../scripts/models-live.ts).
The saved local check log records 70 passing tests; this research did not rerun
the suite or the external projects.

### Gaps and their proper owners

| Gap | Current evidence | Smallest useful next step / owner |
| --- | --- | --- |
| Dynamic questions and candidate sets in native authoring | [parse.ts](../routines/parse.ts) stores questions in the definition; [Routine](../routines/routine.ts) always sends that set. | First demonstrate a code Step that prepares current questions and emits a recorded classifier call. Handle zero/one candidates in code and respect provider limits. No new Control event is required. |
| Code compositions inside a native directory composition | [composeRoutines](../routines/compose.ts) explicitly rejects external step bindings; direct Control composition accepts them. | Deliberately expose code-owned compositions at the callable boundary when needed. Avoid burying model calls inside an opaque Tool and losing their individual history/limits. |
| Per-call model/settings and offered-tool selection | Routine holds one resolved model/settings and fixed tools. | Program policy selects among configured components and authorized tools. Start with preset branches; generalize native execution only after a concrete scenario. Record the actual selection. |
| Jev assessment before native actions or context compilation | Native generation dispatches offered tool calls directly. ContextPolicy is synchronous and pure. | A code-owned composition can issue assessment calls explicitly. Native extensibility must preserve these as recorded calls; do not perform hidden inference inside a context callback or add a mandatory Jev phase to Control. |
| Arbitrary context filtering, partial results, semantic memory | Context selection is prefix removal, not per-item selection or storage retention. | Application policy chooses evidence; context machinery represents selected complete/partial evidence with provenance. Keep original results addressable and avoid splitting unresolved tool exchanges. |
| Ongoing external input, worker progress, steering and durable human response | [Tool](../machine/control/tool.ts) returns one Promise; [Machine](../machine/machine.ts) exposes start/run/cancel/inspect/value/close, without a progress/input/resumption port. | Specify the interaction lifecycle before implementing Foreman-like supervision or voice. Finite polling tools are possible, but are not a proven stream/steering contract. |
| Media/environment/harness integrations | Inspected adapters implement storage, clock, finite generation and classification, not browser/ASR/game/MCP workers. Native generation prepares text; the live image-wire smoke bypasses normal context preparation. | Add concrete adapters and declared capabilities when their scenarios are selected. A successful raw image request does not establish native multimodal execution. |
| Bulk and timing behavior | Step and Control provide bounded concurrency, but no retrieved workload was benchmarked on Berry. | Measure latency, stale-response handling, cancellation, provider throttling and storage overhead under one representative workload. No throughput or hard-real-time guarantee follows from expressibility. |

These findings support keeping Control agnostic. Most missing behavior belongs
to programs, native composition support or adapters. Durable external input and
stream lifecycles may require machine-level guarantees; exact representations
need a separate design decision.

## What not to infer from the examples

TypeSafe's [Jev 1.13 limitations](https://docs.typesafe.ai/model-jaggedness/jev-1.13)
explicitly discuss unreliable arithmetic/date comparisons, distraction from
irrelevant state, adversarial steering, and non-equivalence of separately asked
questions. Therefore:

- Keep exact arithmetic and structural validity in code.
- A valid choice can still be wrong, stale, unauthorized, or unsuitable.
- Tune thresholds against task evidence; do not transfer a Noul threshold to
  Choice or treat confidence as a universal action permission.
- Selecting verbatim text avoids generative rewriting but can still omit the
  decisive fact or select a false claim.
- Prompt-cache disruption and the cost of extra assessment can erase nominal
  token savings; [the Pi integration explicitly documents this tradeoff](https://github.com/MoonTory/pi-jev-harness).

The browser example is especially useful: it checks live DOM targets in code
after classification. A finite answer vocabulary is not sufficient validation
of an external action. The same requirement appears with legal chess moves,
obsolete transcripts, and changed worker state.

## Proposed coverage witnesses

These are recommended next experiments, not implemented work or new requirements.

| Witness | What it should establish |
| --- | --- |
| Jev-led text cascade | Start with Jev, use code to select a small/large generation routine, verify the answer with Jev, and retry only within an explicit bound. Reopen between calls. Demonstrates classifier-led control without a mandatory LLM parent. |
| Dynamic semantic search | Read candidate IDs from a tool, generate current questions, obtain scores, select top results, then ask an LLM using exact selected evidence. Include empty/single/oversized candidate sets and malformed responses. |
| Several judgments in one request | Ask category, severity and escalation together; code ignores irrelevant answers. Verify complete distributions survive recording and restart. |
| Context assessment | Obtain a recorded Jev assessment, select completed evidence, continue generation, and recover omitted originals. Verify that pending calls and authority survive selection. |
| Browser observation/action | Change the observed page before execution; reject the stale target and re-observe. Test a text-entry branch requiring an LLM and a branch that completes with Jev/code alone. |
| External worker supervision | Observe a worker while it runs, assess progress, deliver one scoped steering message, and stop the subtree on cancellation. Explicitly settle crash/reconnect and unknown-effect behavior. |
| Partial voice input | Deliver revised partial transcripts, suppress obsolete decisions, ask for missing information, and accept a later response without duplicating an action. |

Start with the first three. They exercise existing finite-call machinery and
reveal native composition limitations without adding a browser, an external
harness, or a streaming subsystem simultaneously.

## X source inventory

The following inventory records what the public excerpt supports. It is not a
list of independently validated deployments. Reposts and repeated project
announcements are labeled. Quantitative claims are intentionally not adopted.

| Post | Observable use case / evidence limit |
| --- | --- |
| [gregpr07](https://x.com/gregpr07/status/2100411066966749359) | Browser actions; current DOM choices plus a small LLM for text entry. |
| [iam_zachi](https://x.com/iam_zachi/status/2100529273186472318) | DOM element ad/non-ad classification in a browser extension. |
| [ctatedev](https://x.com/ctatedev/status/2100584917092409479) | CLI exposing yes/no, choice, and scoring to existing harnesses. |
| [tamarajtran](https://x.com/tamarajtran/status/2100694549362553153) | Proposed/demo context filtering by scoring tool calls; no reproduced compaction benchmark. |
| [yoheinakajima](https://x.com/yoheinakajima/status/2100777327005511709) | Restaurant/kitchen simulation demo; decision mechanics not described in the short post. |
| [dabit3](https://x.com/dabit3/status/2100780008193020049) | Semantic spreadsheet columns inferred from a header such as urgency. |
| [tdinh_me](https://x.com/tdinh_me/status/2100793777103466615) | Prototype sponsor-segment detection and skipping in YouTube playback. |
| [dabit3](https://x.com/dabit3/status/2100960281769738433) | Intent-based Gmail search; author suggests retrieval before classification for large inboxes. |
| [nikunj](https://x.com/nikunj/status/2101006585481073093) | Multi-criteria ranking of snack products. |
| [ssbrouhard](https://x.com/ssbrouhard/status/2101192698539511985) | Typed triage before choosing a specialist agent or direct handoff; excerpt truncated. |
| [ChannelJuanNews](https://x.com/ChannelJuanNews/status/2101198221280469340) | Lead scoring from prior interactions and spend, followed by targeted offers; excerpt truncated. |
| [jack_gor](https://x.com/jack_gor/status/2101202534819868710) | Codex/ZCode model routing and tool-result relevance; excerpt truncated. |
| [PawelHuryn](https://x.com/PawelHuryn/status/2101212560313757701) | Classification benchmark discussion; full task and methodology not exposed by the excerpt. |
| [YashChaudhary](https://x.com/YashChaudhary/status/2101230125492695454) | Computer-use report: OCR/accessibility, typed action selection, separate writer model. |
| [PositiveGamma](https://x.com/PositiveGamma/status/2101282618193117252) | CLI ranking of documents against supplied criteria. |
| [adil_kadival](https://x.com/adil_kadival/status/2101297611764589008) | Support-ticket labeling and routing; performance claim not reproduced. |
| [mehdiyarix](https://x.com/mehdiyarix/status/2101308575989526823) | General structured-decision argument; no specific application established by the excerpt. |
| [LuigiProof](https://x.com/LuigiProof/status/2101308840629444648) | JevSpeak: semantic questions followed by deterministic text assembly. |
| [LuigiProof](https://x.com/LuigiProof/status/2101310173767987561) | Another JevSpeak announcement; same use-case family as the preceding post. |
| [singh_abinashi](https://x.com/singh_abinashi/status/2101491068004901342) | Cheaper-model selection demo; detailed routing implementation not exposed in the excerpt. |
| [runzhuotao](https://x.com/runzhuotao/status/2101494136717418988) | MuJoCo robot simulation using structured observations and parallel judgments; excerpt truncated. |
| [tokifyi](https://x.com/tokifyi/status/2101555687264485480) | Screening property listings against policy criteria; flagged cases not independently validated. |
| [prozpect_](https://x.com/prozpect_/status/2101575998743695825) | Flappy Bird controller choosing between FLAP and NOOP. |
| [jevwatch](https://x.com/jevwatch/status/2101590528622277079) | Secondary report of accessibility-driven app testing with agent-device; original project not independently matched here. |
| [SadAlbert10](https://x.com/SadAlbert10/status/2101598960926527741) | Speculative future-event probability toy, not a validated forecasting application. |
| [yanoshin_jp](https://x.com/yanoshin_jp/status/2101619711977074727) | Claude summarizes corporate filings and Jev classifies sentiment; calibration claim not reproduced. |
| [richard_epsilla](https://x.com/richard_epsilla/status/2101619962477781446) | SystemOneHarness/Mario announcement; rate and game-performance claims not reproduced. |
| [Paiky16](https://x.com/Paiky16/status/2101628198928982219) | Identifying suspected adverse-drug-effect sentences in public literature; excerpt truncated. |
| [3MindedScholar](https://x.com/3MindedScholar/status/2101629754571174059) | Pre-publication tone, virality, and cringe scoring demo. |
| [twid](https://x.com/twid/status/2101642632837366105) | Discord bot intent routing including weather and image requests. |
| [otto_explorer](https://x.com/otto_explorer/status/2101650415897243985) | Local-model distillation experiment; training/serving research rather than a Berry application. |
| [milonspace](https://x.com/milonspace/status/2101653642780799389) | Agent microdecision experience report; no additional concrete mechanism exposed in the excerpt. |
| [auxten](https://x.com/auxten/status/2101656770334937183) | Claude Code as director; Jev chooses CLI worker and effort, with a task ledger. |
| [thecoderpanda](https://x.com/thecoderpanda/status/2101657665835249905) | shipit-gate: Git state assessed before a CLI permits a release. |
| [ashutoshpuro97](https://x.com/ashutoshpuro97/status/2101660362882085299) | Always-on assistant deciding whether speech is addressed to it; excerpt truncated. |
| [m_lagnajit09](https://x.com/m_lagnajit09/status/2101661460598587509) | sgrep: semantic code location before selected text is supplied to an LLM. |
| [DokasIoann59897](https://x.com/DokasIoann59897/status/2101666964296941772) | Adaptive-system hazard-proximity demo; short excerpt does not establish concrete operating guarantees. |
| [smhumair](https://x.com/smhumair/status/2101676418040266818) | DuckDB UDF scoring rows against a natural-language preference. |
| [0xMorlex](https://x.com/0xMorlex/status/2101676757082341786) | Agent X-Ray: trace assessment and proposed repairs; repair implementation not verified. |
| [xinqiliu888](https://x.com/xinqiliu888/status/2101678651062497369) | Senseek: semantic find/highlight on a web page. |
| [hijaidev](https://x.com/hijaidev/status/2101679778801893685) | Jev CLI: claim/evidence verification, content screening and classification. |
| [pinecone](https://x.com/pinecone/status/2101687938811650339) | Pinecone retrieval followed by natural-language-criteria reranking. |
| [amirhusain_tx](https://x.com/amirhusain_tx/status/2101689234851860851) | jevchat: information retrieval plus fact selection and answer assembly. |
| [suvsahoo05](https://x.com/suvsahoo05/status/2101775730761974234) | Browser extension filters repetitive, low-quality or irrelevant feed items. |
| [cyrilXBT](https://x.com/cyrilXBT/status/2101854380408672401) | Secondary browser-agent report of the flight-search example; not a separate demonstrated pattern. |
| [Arbistocks](https://x.com/Arbistocks/status/2101864009955946573) | Proposed/in-progress use in arbitrage decision logic; profitability and production operation unverified. |
| [QiaoGeorge](https://x.com/QiaoGeorge/status/2101865689099424218) | Customer-care triage driven by MongoDB change events; excerpt truncated. |
| [jedi_lus](https://x.com/jedi_lus/status/2101882964384858245) | Local Laya versus Jev classification/NLI benchmark; author labels it informal. |
| [DevItaliya22](https://x.com/DevItaliya22/status/2101891949007687932) | Chess experiment reports invalid decisions; illustrates need for legal-action filtering. |
| [Chrisondesk](https://x.com/Chrisondesk/status/2101894289475485849) | Comment-moderation demo; reported cost not reproduced. |
| [aaronedell](https://x.com/aaronedell/status/2101897023800918285) | Local/cloud decision cascade in OpenClaw; uses Jev-like alternatives, not proof of official Jev equivalence. |
| [zohaibtanwir](https://x.com/zohaibtanwir/status/2101897187970171176) | Batch email-classification demo; throughput not reproduced. |
| [dannylivshits](https://x.com/dannylivshits/status/2102252669784260769) | Open-source scam-email screening announcement; author emphasizes threshold/parameter dependence. |
| [dhruv_ko](https://x.com/dhruv_ko/status/2102258860925038625) | Chess-harness benchmark; claimed rating not independently validated. |
| [fazlerocks](https://x.com/fazlerocks/status/2102359122754834650) | DOM-based ad hiding with cached decisions; browser-extension demo. |
| [Kacper95682155](https://x.com/Kacper95682155/status/2102361260574564755) | AgenticOS browser operation/target choice and concurrent browsers; excerpt only. |
| [tryAlanAI](https://x.com/tryAlanAI/status/2102436466723025095) | Job-application first-pass triage followed by human review. |
| [lovelylogicss](https://x.com/lovelylogicss/status/2102501731137360365) | Classifier screening of dangerous shell commands; comparative failure counts not reproduced. |
| [jcurtis](https://x.com/jcurtis/status/2102504937074597970) | Search-provider evidence retrieval followed by a yes/no decision. |
| [trevin](https://x.com/trevin/status/2102508419504914876) | Semantic search over book plot summaries, not over full books. |
| [gkvoelkl](https://x.com/gkvoelkl/status/2102719563573989397) | Rust/Bevy ant-colony simulation with text instructions and inspectable decisions. |
| [KaranVaidya6](https://x.com/KaranVaidya6/status/2102805078210126021) | Routing events from several application connectors to agents; volume claim not reproduced. |
| [drinkzima](https://x.com/drinkzima/status/2102873535563903093) | Omni product-classification comparison; accuracy and speed claims not reproduced. |
| [zhongming_yu](https://x.com/zhongming_yu/status/2102980331939008816) | CodeNib benchmark report: model-planned grep plus Jev code reranking; no benchmark rerun. |
| [jetwaniavinash](https://x.com/jetwaniavinash/status/2103088357077328290) | Claude Code memory write gate deciding whether a message should be retained. |
| [dev_brok](https://x.com/dev_brok/status/2103162585424007268) | Jev combined with Stockfish in a chess experiment. |
| [GiladShips](https://x.com/GiladShips/status/2103164128638517307) | Chrome dinosaur game controller; rate and score claims not reproduced. |
| [SiddhitSanghavi](https://x.com/SiddhitSanghavi/status/2103168340982137015) | Classification-path routing demonstration; no further mechanism established by excerpt. |
| [k0nOO](https://x.com/k0nOO/status/2103169003376062595) | Voice interviewer plus semantic whiteboard-state judgments; long post truncated. |
| [eSaadster](https://x.com/eSaadster/status/2103170550356906180) | Claude Code effort selection per prompt, with unchanged effort on timeout/error. |
| [jstnwst](https://x.com/jstnwst/status/2103231556555076053) | Website-generation pipeline involving Jev; its exact downstream role is outside the exposed excerpt. |

### Unavailable original posts

These four originals returned HTTP 404 from public oEmbed during this review.
Their topics below come only from the discovery index and are **not verified**.
A 404 here does not establish that a post was deleted or never existed.

| Original | Discovery-index topic, not verified |
| --- | --- |
| [X post](https://x.com/Z_K_F_/status/2101686180496519208) | K-DECK trading terminal |
| [X post](https://x.com/nautahakk/status/2102150665359261742) | DeepSeek/Codex routing |
| [X post](https://x.com/Avisolei/status/2102257004454830093) | Flashcard distractor ranking |
| [X post](https://x.com/Avisolei/status/2102259892388053150) | Another flashcard-ranking post |
