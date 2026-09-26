# Berry direction: an open language machine

Date: 2026-09-26.
Status: accepted product and architectural direction from the user's discussion.
This document owns the long-term thesis and decision criteria. Implementation
status belongs to the [implementation reference](IMPLEMENTATION_REFERENCE.md);
market demand and business outcomes remain [hypotheses](../PRODUCT_HYPOTHESIS.md).

## The enduring environment

**The user's environment should outlive changes of models, agents, providers,
and hosts.** People should be able to add useful behavior, replace components,
and retain their work without reconstructing their digital environment.

Berry is the language machine and meta-harness beneath that environment. People
create, install, and adapt agents and libraries; every supported composition can
use the machine's catalog under its grants. The personal assistant is the main
agent, built through the same composition mechanisms available to other authors.
Creation and daily use belong in the same environment.

User control means control over compositions, retained data, permissions, and
resource selection. Inference may run locally or remotely. Remote computation
is compatible with this direction when its dependencies and guarantees are
explicit. A particular hosting arrangement does not establish independence.

## What the computer analogy contributes

The user's IBM PC reference means assembly from replaceable components,
published boundaries, and extension by independent authors. IBM describes using
market components and publishing technical references for software and
peripherals. That is a useful design precedent, not a prediction of Berry's
adoption or economics. [IBM's history of the PC](https://www.ibm.com/history/personal-computer)

For Berry, independent authors should be able to supply agents, libraries, and
adapters through documented contracts. Using an existing execution contract
should not require changing Control. A genuinely new lifecycle needs an explicit
contract and evidence that the existing mechanisms cannot provide its guarantee.

Keep the product vocabulary in the [product frame](../PRODUCT_FRAME.md).
Computer, OS, desktop, and application APIs explain relationships; they do not
require a replica of a host OS or additional product entities.

| Responsibility | Owner |
| --- | --- |
| Complete behavior, its triggers, and optional human-facing interfaces | Agent composition, native or supplied through an external harness |
| Reusable behavior, semantic policy, and task-specific decisions | Routines, libraries, skills, and code composed by agents |
| Configured resources and common execution guarantees | Machine contracts, with Control owning call admission and scheduling |
| Provider encoding, host mechanisms, and external harness integration | Adapters behind the corresponding contracts |

An agent is a meaningful complete composition even when generic mechanisms
execute it. Assistant, development, and reflection roles do not require distinct
core execution types. Interface support is independent of role; Conversation UI
is shared by agents that support it. Long-lived usefulness does not require a
continuously running model loop.

## Decisions and enforcement

Models can plan, route work, select context, or judge completion. These policies
belong in compositions and may use different catalog models. The machine admits
their proposed actions through explicit executable rules for authority, limits,
scheduling, cancellation, accounting, and recording. A model's proposal cannot
grant itself permission or bypass an execution limit.

Deterministic enforcement does not make an entire run deterministic. External
observations, timing, model outputs, and effects retain their declared
uncertainty. For an external harness, promise only the controls and observations
its adapter can actually enforce or obtain.

## Substitution with evidence

Compatibility has three separate checks: accepted input/output structure,
required interaction and lifecycle guarantees, and acceptable task behavior.
Evaluate a particular combination of model, settings, routine, tools, and input
distribution against declared quality, latency, cost, and supervision criteria.
A model descriptor or matching API alone cannot establish that result.

Useful replacement can be demonstrated for one routine or task at a time; the
platform does not need universal model equivalence before it can provide value.
State the evaluated scope and limitations. An already accepted call keeps its
recorded selection. [Model Catalog](MODEL_CATALOG.md) owns selection and binding.

## Records and user ownership

Immutable content and recorded requests should make accepted work inspectable:
which retained instructions and inputs were submitted, which decisions returned,
and which actions the machine accepted. This is evidence at the recorded
boundary. It does not prove a model's internal reasons, the truth of an external
result, or an identical result from a future invocation. Hashes alone do not
authenticate history against an actor able to rewrite both content and hashes.
[History](HISTORY.md) owns the exact recording and recovery guarantees.

Bundles serialize selected finite graph closures for building, exchanging, and
loading content. Startup and later development use the same mechanism. A root's
contract determines whether its closure is a composition, data, or history;
content dependence, causality, and authority remain distinct. The receiving
machine binds and authorizes its own resources. Private state and credentials
are not implicitly part of a distributable agent. [Bundles](BUNDLES.md) owns this
contract and its delivered scope.

## Open contracts and sustainable value

The long-term objective is documented, durable extension contracts that let
agents and libraries survive supported component changes. Build on ecosystem
protocols where they fit. Openness should permit independent implementations and
meaningful export under explicit access and restoration rules. The user should
be able to leave and choose to stay for utility, reliability, creation quality,
and support. Opaque memory and compulsory proprietary dependencies are not the
intended basis of retention.

This does not freeze immature contracts. We are developing v1: keep existing
version markers, remove superseded forms, state incompatible changes explicitly,
and preserve user state. Neither this direction nor a previous development reset
authorizes another reset or an automatic history rewrite. Full machine transfer
and arbitrary extension compatibility remain separate delivery questions.

## What should demonstrate the platform

A useful first agent establishes an application outcome. Demonstrate additional
platform value when a second agent reuses libraries, configuration, resources,
or permitted data with less human setup and rework. Then test a supported model
change while preserving the person's work and acceptable task quality. Bundle
exchange should exercise the receiving machine's own resource bindings and
grants as that journey becomes supported.

Measure time to an accepted result, adaptation effort, ongoing review and
correction, and recovery behavior. Agent counts and model-call volume alone do
not establish value. Matched product trials and willingness to pay belong to
the [product hypothesis](../PRODUCT_HYPOTHESIS.md); architecture cannot prove them.

## Engineering priorities

Before adding a mechanism, identify the user journey, the owner of its state
and authority, and the guarantee existing composition cannot supply. Require a
behavioral witness for that guarantee. Prefer a reusable boundary over special
treatment for a particular agent, model, or host.

The current foundation priority remains immutable memory, explicit references,
closures, bundles, loading, and the common build/install/run journey. Follow the
[implementation order](IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates)
and [foundation review](FOUNDATION_REVIEW.md). This direction does not move
process/resource lifecycle, external harness integration, or distributed hosting
ahead of those decisions.

Interactive media and long tasks may need different service guarantees. Add
scheduling mechanisms only after a concrete workload establishes latency,
capacity, cancellation, and interference requirements. Two classes of work do
not by themselves justify two schedulers. Use existing host mechanisms through
the [resource contracts](RESOURCES.md).

## Evidence and limits of the market analogy

Primary sources checked on 2026-09-26. Short quotations identify the source's
terms; the consequences below are Berry's interpretation.

| Source | What it establishes | Consequence for our reasoning |
| --- | --- | --- |
| [IBM PC history](https://www.ibm.com/history/personal-computer) | An "open architecture", published technical references, independent compatible systems, and later declining PC business profitability. | Architectural adoption does not guarantee that its originator captures the economic value. |
| [Anthropic's MCP announcement](https://www.anthropic.com/news/model-context-protocol) | A "universal, open standard" for connections between AI systems and data sources. | Model vendors also contribute open boundaries; a claim that all vendors only build closed environments is too broad. |
| [Google ADK](https://github.com/google/adk-python) | The framework describes itself as "model-agnostic, deployment-agnostic" and documents composition and evaluation. | Modularity and model choice already appear in competing approaches; documentation alone does not establish behavioral equivalence. |
| [AIOS](https://arxiv.org/abs/2403.16971) | An "LLM Agent Operating System" with resource services separated from agent applications and an SDK boundary. | The agent-OS framing and resource separation are prior art, not sufficient differentiation. |
| [MemGPT](https://arxiv.org/abs/2310.08560) | "Virtual context management" inspired by hierarchical memory. | Context-management analogies have prior art; assess Berry through its concrete contracts and demonstrated outcomes. |

These sources do not establish Berry's superiority, universal model
interchangeability, or an inevitable transition from integrated products to an
open platform. The proposed advantage must be demonstrated across creation,
reuse, substitution, retained work, and dependable everyday use.
