# Berry product hypothesis

Date: 2026-09-24
Updated: 2026-09-26

Status: working product hypothesis derived from the product discussion. This
document records adoption and business assumptions and the evidence needed to
justify them. The accepted [product frame](PRODUCT_FRAME.md) owns product scope
and vocabulary: people create and install agents and libraries, and extend the
personal assistant through reusable routines. It does not claim that every
described capability is implemented. Market demand, growth rates, willingness
to pay, and competitive superiority are not verified.

The accepted [long-term direction](docs/DIRECTION.md) is an open environment
that outlives component changes. That document owns the IBM PC analogy and
current primary evidence; this one owns the demand and business tests. The
analogy does not establish market timing, inevitable adoption, or who captures
economic value.

The dated [market trajectory research](docs/MARKET_TRAJECTORY_2026_09.md) traces
primary-source reference points from ChatGPT's 2022 launch through 2026-09-26,
separates commercial evidence from product announcements, and sets conditional
forecasts for March and September 2027. Its competitive findings and proposed
tests inform this hypothesis; they do not establish demand or change the
accepted implementation priorities.

## Core hypothesis

Berry should be a personal environment for installing, creating, and adapting
agents and libraries of reusable routines. Agents combine behavior, models, tools,
and access to the user's permitted context, with a dedicated interface where
useful. Libraries extend the personal assistant or other agents.

Creation and daily use should happen in the same environment: a separate
development session produces an agent, the person launches it in Berry, and
later iterations preserve their data. A useful agent may combine a visual
interface, deterministic operations, background work, and selected model calls.
Its continued usefulness does not depend on continuously running inference.
These are product requirements; demand for that experience remains a hypothesis.

The environment belongs to the user's ongoing work. Installed provider components
supply model resources described by their own catalogs. Supported access can be
replaced through explicit contracts. Agents, libraries,
personal context, and configured behavior should remain useful as the user adds
capabilities or changes model providers. Replaceability is scoped to supported
contracts and demonstrated task quality, rather than a promise that every model
can perform every routine.

The market hypothesis is that people will adopt and pay for this environment
when it substantially reduces the effort of putting another useful agent to
work in their lives and keeping it useful over time.

User promise:

> Install a capability, make it work your way, and use the models you choose.
> Keep your agents, libraries, and accumulated context as those models change.

## Where pressure could accumulate

The proposed growing resource is the amount and variety of useful work people
can delegate to agents. Model count alone does not establish user demand.
Longer execution matters when it produces useful results with less supervision.
Persistent availability and retained data can provide value between executions;
execution duration or inference volume alone is not a success measure.

The causal hypothesis is:

1. Improving models make more kinds of work feasible to delegate.
2. Authors package those capabilities into specialized agents and reusable libraries.
3. A person wants several of these capabilities for their own circumstances.
4. Each additional solution can require setup, context entry, adaptation,
   supervision, and maintenance.
5. The user's effort becomes a constraint on how much of the available work
   they can actually delegate.

The pressure point is the transition from **a useful agent exists** to **it
reliably works for me as part of my everyday environment**.

The user problem we need to observe is:

> I could automate more of my work, but setting up and managing those
> automations has become another job.

Several pains may follow from this one cause:

| What grows | Potential user pain | What Berry must demonstrate |
| --- | --- | --- |
| Useful specialized agents and libraries | Repeated setup before receiving value | A short path from installation to a useful result |
| Agents used by one person | Re-entering context and transferring changes | Relevant context can be reused with permission |
| Long or recurring assignments | Tracking progress, waiting, failures, and decisions | Understandable execution with less supervision |
| Personal rules and exceptions | Repeated customization and repair | Behavior can be adapted without personally maintaining its implementation |
| Viable models and providers | Rebuilding a workflow to use a different model | Model substitution preserves the environment and acceptable task quality |

The demand hypothesis depends on people wanting multiple useful delegated
processes. An increase in published agents, repositories, or model releases is
insufficient evidence on its own.

## Why independence from model vendors matters

Vendor independence is a foundational product decision. Berry should use a model
catalog across vendors, with suitable defaults and explicit user choice. Different
parts of an agent may use different models for conversation, classification,
speech, images, or other supported capabilities. Created agents and library
routines use that catalog under their grants; access is not exclusive to the
personal assistant.

The user should be able to adopt a better-suited model, change their spending,
or replace an unavailable provider while retaining agents, libraries, configuration,
and accumulated context. An author should be able to distribute an agent or library
to people whose supported model choices differ from their own.

The associated pressure hypothesis is that the more a person invests in their
environment, the more valuable it becomes to improve or replace its model
components without rebuilding that environment.

Provider connectivity and behavioral portability require separate evidence.
An API connection does not establish that a routine will perform its task well
on another model. The promise must apply to supported models that satisfy the
agent's or routine's requirements and pass meaningful task checks. Evaluate the
model, settings, routine, tools, and input distribution together, including
interaction guarantees, quality, latency, cost, and human review effort. Useful
substitution for a particular recurring job can establish value without waiting
for universal model interchangeability.

## The agent people install

An installed agent should combine:

- An optional interface appropriate to its work: a conversation or a dedicated
  view for inspecting, editing, and acting where useful.
- Behavior composed from routines, deterministic code, and model-directed
  decisions as appropriate, with bounded work triggered by input or events.
- Models selected from the environment's catalog when the behavior needs them.
- Persistent task state and access to relevant, permitted personal context.

For example, a project agent could show commitments, deadlines,
and pending decisions while it identifies changes, gathers missing
information, prepares follow-ups, and updates its work after replies arrive.

Desktop and mobile clients should expose the same personal environment. A
default personal assistant should provide immediate utility and use the same
machine and composition mechanisms available to agent authors. Creation
libraries should help people build additional agents and extend the assistant
through conversation.

For ongoing assignments, execution placement must be explicit. Closing a client
must have a predictable effect on work: hosted execution, a running local host,
or a visible pause. Users need clear progress, costs, decisions, and controls.

The longer-term platform direction includes moving machines between supported
hosts through import/export, expanding their resources, and connecting independent
machines into networks or federations. A machine retains its own identity,
state, and authority across supported placements. This extends the machine's
scope beyond the first personal assistant; it does not add distributed
execution or federation to the initial product experiment. The technical framing
is in the [implementation reference](docs/IMPLEMENTATION_REFERENCE.md#placement-portability-and-connected-machines).

## Routines and composition

The language machine is the shared foundation beneath native and external agent
implementations. Its assembly configures models, tools, ports, and resources;
the running machine provides their lifecycle and execution guarantees. An agent
is the complete behavioral composition that uses those resources. Machine
configuration and agent composition are distinct, even when shipped together.

The intended authoring experience lets a person describe behavior and have Berry
generate or adapt routines and their compositions. A routine's frontmatter and
instruction define a reusable callable capability; another routine can use it
as a named tool. Exact operations can be supplied by code routines, components and
connected tools.

A routine is the reusable unit in Berry's native authoring format. An execution
holds running state and may issue many calls. A routine call starts a child
execution; an ordinary tool call need not. Calling a routine does not by itself
make it a separate agent. Complete agents may compose many routines and tools,
and may incorporate externally implemented agents through adapters.

The product hypothesis is that reusable routines reduce the effort of creating
and changing agent behavior. A user should be able to request a change in how an
agent works and inspect the resulting behavior and interface. Reusing a library
across agents should reduce repeated implementation and adaptation effort.

The [product frame](PRODUCT_FRAME.md#skills-selected-during-execution) additionally
allows agents to discover and activate skills as work develops. A routine or
library can be offered this way. The hypothesis is that selection when needed
reduces manual setup and irrelevant context; evaluate whether agents choose the
right skill, use it correctly, and preserve the person's constraints. Background
agents such as reflection can reuse the same libraries while carrying out their
own work under explicit triggers and resource limits.

This product document does not replace the machine's technical contracts.

Supporting external agent harnesses is part of the intended direction. Berry
should be able to incorporate useful external agents through adapters and
supported protocols. Their execution, available context, and permissions must
be represented honestly; connecting a harness does not automatically unify its
internal memory or behavior with Berry's.
Model choice and resource limits apply only where that integration exposes
enforceable controls. An external agent that uses its own provider connection
does not gain catalog-based model substitution simply by being connected.

## Accumulated context and distribution

A person should be able to find an agent or library on the web, install it into
Berry, grant the relevant access, and adapt it to their own needs. Sharing an
agent or library distributes reusable behavior and any associated interface;
each recipient uses their own data and credentials.

The central platform hypothesis is that a second agent can become useful with
less setup and rework because it reuses libraries, configuration, resources,
or relevant permitted context already established in the environment.

For example, after using Berry for project work, a person could install an
agent or library for reflection and proactive follow-up. With permission, it could
use prior commitments, decisions, and outcomes to identify useful next actions.
We must test whether that context improves its results and reduces repeated
explanation. A shared data store alone does not establish this benefit.

The proposed distribution sequence is:

1. Berry supplies useful agents and libraries and demonstrates concrete outcomes.
2. Users install them through direct links or a catalog.
3. Prosumers adapt agents and libraries to their own processes and share those versions.
4. Developers and domain experts supply reusable routines, components, and
   complete agents to an existing audience.

The proposed bridge connects authors' reusable solutions to users' personal
environments. The [product frame](PRODUCT_FRAME.md) defines that common place
to run, extend, and share agents and libraries. This ambition is not evidence
that a marketplace or a dominant standard will necessarily emerge.

## Initial audience and entry

The intended early audience is prosumers, particularly people who work for
themselves and are willing to shape tools around their own processes. Developers
and technically capable authors are also an audience for creating reusable
agents and libraries.

The first test should concentrate on one recurring job with observable value.
Managing commitments across client projects is a candidate from this discussion;
it is not a selected or validated market segment. Interview evidence should
determine which job has both an existing workaround and sufficient willingness
to adopt a new environment.

Initial delivery should include one useful agent, conversational
adaptation, installation and sharing, and a second agent that can benefit
from the same permitted context. This makes the platform hypothesis testable
without requiring a broad catalog at launch.

This is the product experiment after the technical foundation, not the scope of
the first machine implementation. The smaller implementation stages are defined
in the [implementation reference](docs/IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates).

## Competitive frame

**OpenClaw and Hermes Agent are direct competitors.** This is a product-positioning
decision from the discussion. Evaluate Berry against them as alternative personal
agent environments, including their actual setup and everyday use.

The following facts were checked against primary sources on 2026-09-24.
Documentation establishes advertised capabilities; comparative usability and
reliability have not been verified through matched product trials.

| Product or category | Verified overlap | Implication for Berry |
| --- | --- | --- |
| OpenClaw | Documents multiple model providers, gateways, and local runtimes. [Provider directory](https://docs.openclaw.ai/providers) | Choosing between vendors is already part of direct competition. |
| Hermes Agent | Documents cloud and self-hosted model providers, provider switching, and a skills system. [Providers](https://hermes-agent.nousresearch.com/docs/integrations/providers), [Skills](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills/) | Model choice and reusable behavior are already part of direct competition. |
| Claude | Documents installable plugins containing skills, connectors, and subagents, with customization through Cowork. [Plugins](https://support.claude.com/en/articles/13837440-use-plugins-in-claude) | Installation and conversational customization are established competitive capabilities. |
| OpenAI | Documents distributable plugins combining skills, MCP servers, and optional UI for ChatGPT and Codex. [Plugin architecture](https://developers.openai.com/plugins/concepts/plugins) | A bridge between application authors and assistant users is already being built. |
| Google ADK | Documents YAML agent configuration, compositions, and support for AgentTool. [Agent Config](https://adk.dev/agents/config/) | Declarative configuration and calling an agent as a tool cannot establish uniqueness by themselves. |
| Paperclip | Presents orchestration of external agents with goals, tasks, budgets, and governance. [Product site](https://paperclip.ing/) | Coordinating multiple harnesses is another existing competitive category. |

Berry's proposed advantage is the combined user experience: install an
agent or library, adapt its behavior and interface, use accumulated context,
and choose models across vendors while retaining the environment.
That advantage must be demonstrated against the direct competitors. This
document does not assert that they lack any particular feature in that sequence.

The [direction research](docs/DIRECTION.md#evidence-and-limits-of-the-market-analogy)
also records open ecosystem work by model vendors and prior agent-OS research.
Neither the OS framing nor model choice alone establishes differentiation. Test
the complete user journey against actual alternatives.

## Validation and reasons to revise the hypothesis

The strongest initial signal would be people who already want additional agent
capabilities but abandon them because setup and ongoing supervision are too
costly. Observe their current attempts and compare the same jobs in Berry,
OpenClaw, Hermes Agent, and their existing tools where applicable.

| Hypothesis | Evidence to collect | Evidence against it |
| --- | --- | --- |
| Adoption effort is a meaningful constraint | Time and assistance required to reach the first accepted result | Users have little trouble adopting their existing alternatives |
| Routines make adaptation accessible | Users successfully change behavior and UI without developer intervention | Ordinary changes repeatedly require our engineering help |
| Composition creates platform value | A second agent reuses libraries, configuration, or resources with measurably less setup and rework | Each agent requires another independent integration and maintenance effort |
| Shared context increases value | The second agent needs less explanation and produces better accepted results | Context reuse adds little benefit or repeatedly introduces irrelevant information |
| Model independence matters | Users make useful provider changes while preserving agents and task quality | Users rarely need this choice, or substitutions cause excessive repair work |
| Delegation reduces work | Time saved after accounting for review, correction, and supervision | Agent maintenance consumes the time it was meant to save |
| Distribution can expand adoption | Other people install and use shared agents or libraries | Agents and libraries remain useful only to their original authors |
| The environment has commercial value | Continued use and payment, with viable execution and support costs | Interest remains exploratory or requires unsustainable assistance |

A suggested first experiment is a six-week cohort of twenty people doing the
same recurring job. These are planning parameters, not market benchmarks.
Before starting, agree on task-specific acceptance criteria, baseline effort,
pricing, and the evidence required to continue investment.

Deliver the first agent, observe adaptations and library reuse, introduce a
second agent reusing those capabilities and relevant permitted context, and
test a supported model change while preserving work and acceptable task quality.
As exchange is supported, test installation on a compatible receiving machine
with its own resource bindings and grants. Measure retention and human effort
across the whole sequence rather than only successful installations or model calls.

Payment for one agent would support that agent's business. Evidence
for a broader Berry platform requires additional value from adaptation,
multiple agents, library reuse, context reuse, distribution, or model independence.

## Business hypothesis

Test a subscription for a useful personal environment and dependable ongoing
execution, with understandable usage limits. Measure inference, hosting, and
support costs alongside willingness to pay. Third-party agent and library sales or
marketplace fees are a later hypothesis that depends on actual distribution.

The business should earn voluntary retention through useful agents, dependable
execution, creation experience, and support. The user should be able to inspect
and export their work through documented contracts; trapping memory or requiring
a proprietary provider is not the intended business advantage. Whether these
benefits support sustainable revenue requires evidence, not an assumption that
controlling an interface will reproduce historical platform economics.

The value to establish is a lower cost in human effort to add and sustain useful
delegated work, while preserving the user's environment across agents
and model vendors.
