# Berry product frame: the language machine

Date: 2026-09-25
Updated: 2026-10-05

Status: accepted product direction from the user's discussion and terminology
clarifications on these dates. This document defines the intended experience and
product boundaries; the journeys and acceptance criteria make that direction
concrete as proposed scenarios. Implementation and verified delivery are tracked in the
[implementation reference](docs/IMPLEMENTATION_REFERENCE.md) and its linked
contracts. Market and business assumptions remain in the
[product hypothesis](PRODUCT_HYPOTHESIS.md). [Direction](docs/DIRECTION.md) owns
the long-term thesis, the IBM PC analogy and its limits, and the criteria for
deciding what belongs in the machine.
The [platform dictionary](docs/TERMINOLOGY.md) owns technical meanings. Product
words such as agent or application do not turn installed components, resources
and machine subsystems into the same entity.

## Product definition

Client direction, 2026-10-05: Berry is a generic personal environment for both
personal and professional use. The installed set of agents determines its purpose.
The client should use a desktop and taskbar model: launch installed agents,
switch open instances, and manage installation through familiar interactions.
The OS analogy does not rename agents to applications or introduce OS entities.
The [client UX architecture](docs/CLIENT_UX_ARCHITECTURE.md) records the research,
proposed interaction design, implementation boundaries, and acceptance gates.
Its implementation record distinguishes the delivered shell scope from remaining
installation, accessibility, and platform gates.

**Berry is a personal language machine: an environment where a person can
create, install, and adapt agents and libraries of reusable routines. Agents
run using the machine's catalog of models and configured tools.**

An agent can combine deterministic code, model-directed behavior, retained data,
and its own graphical interface. It need not be a chat or continuously invoke a
model. Standalone solutions use the agent vocabulary; their internal computation,
data, IO, and host resources keep their own responsibilities.

The machine supports both agents composed inside Berry and existing agents
with their own harnesses. The user's term **meta-harness** describes this scope:
Berry supplies an environment beneath different agent implementations while
also providing the means to create new ones within it.

The machine supplies model capabilities, tools, state and history, permitted
context, and input/output channels. Common execution rules govern invocation,
parallel work, waiting, cancellation, recovery, and resource use. Agents determine
how to compose those resources to accomplish their tasks.

The personal assistant is an agent that can help people use the machine, find
other agents, install libraries, and create or change behavior. It can be the
person's preferred entry point when installed and selected. It uses the same
composition and client contracts as other agents; the shell does not require it
as the center of every environment.

The intended user promise is:

> Describe what you want to create or delegate. Create an agent or install one, extend
> your assistant with reusable routines, and choose suitable models without
> rebuilding your personal environment.

The environment should outlive changes of models, agents, providers, and hosts.
People retain control of their compositions, permitted data, and resource choices.
Independent authors should extend the environment through documented contracts;
the personal assistant and supplied agents use those same boundaries. Local and
remote model connections can both serve this direction. Portability applies to
supported contracts and evaluated behavior, not arbitrary component substitution.

## Vocabulary and the computer analogy

The user chose the computer and operating-system analogy to explain the
relationship between an extensible environment, its resources, and independently
created capabilities. Installed agents play the familiar role of applications;
the native routine format and callable contracts play the role of a platform
API. The Win32 comparison concerns that role only.

Product entities use agent terminology. People create and install **agents and
libraries**. An agent may have a dedicated interface when its work benefits from
one. An interface does not require another top-level product entity.

The terminology references were checked on 2026-09-25. Anthropic names
"Agents", "Routing", "Parallelization", and "Evaluator-optimizer" in
[Building effective agents](https://www.anthropic.com/engineering/building-effective-agents).
The OpenAI Cookbook calls its reusable pattern a "routine" and says it is
"not strictly defined" in
[Orchestrating Agents: Routines and Handoffs](https://developers.openai.com/cookbook/examples/orchestrating_agents).
MCP names "Tools" and "tools/call" in its
[tool contract](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).
Agent Skills names "Discovery", "Activation", and "Execution" in its
[overview](https://agentskills.io/home), and "Progressive disclosure" in the
[specification](https://agentskills.io/specification#progressive-disclosure).
The latter separates skill metadata, instructions, and resources loaded as needed.
These are vocabulary references. Berry's meanings below follow the user's
decisions; they do not claim a universal taxonomy or adopt a vendor's execution
architecture. Library and meta-harness are user-selected product terms.

| Term | Meaning in this product frame |
| --- | --- |
| Language machine | The user's environment, with its own identity, configuration, state, resources, and common execution guarantees. |
| Agent | A complete solution composed from routines, code, models, tools, data access, optional interfaces, and other agents, or supplied through an external harness. Its behavior can be deterministic, model-directed, or both. |
| Personal assistant | An agent for everyday assistance and for using, creating, and extending capabilities in the machine; an optional preferred entry point. |
| Routine | A reusable callable unit of native behavior with an input/output contract and declared connections, implemented through a model or code. A routine can participate in several agent compositions. |
| Instructions | Content that guides model behavior. Reusable instruction definitions can be included or loaded; they are not independently callable routines. |
| Library | Reusable routines and supporting code, tool definitions, and evaluations that an agent can use. Its distribution format remains to be specified. |
| Bundle | A transferable byte representation of a selected graph closure. Its root determines whether the content describes an agent, library, data, or history. [Bundles](docs/BUNDLES.md) specifies the implemented common v1 encoding. |
| Skill | Instructions and supporting resources an agent can discover and activate when needed. A routine or library can be made available through a skill. |
| Model catalog | The machine's configured model capabilities across providers, available to agents under their requirements and permissions. |
| Tool | A callable capability for computation, observation, or action. |
| External harness | The execution implementation brought by an external agent, connected through the capabilities its integration exposes. |

The user's 2026-10-05 direction explicitly adopts a desktop/taskbar interaction
model. It does not prescribe an OS process model or platform ABI. Keep established
Berry and AI terminology for entities and capabilities; a familiar application
experience does not create a second application registry or execution owner.

## Startup content and the machine

Before loading the main agent, build the selected startup bundle from its
sources and dependencies. It supplies the initial assistant, libraries, and
selected supporting agents. The entry is declared data; assistant, development,
and reflection behavior does not become hardcoded machine policy.

The user's boot-image analogy describes the bundle's role. Machine identity,
user data, history, credentials, and physical host resources remain separate.
Changing the bundle changes the available behavior without implicitly replacing
the person's accumulated environment. Startup and later development use the
same build mechanism, specified in [Bundles](docs/BUNDLES.md). The current bounded
native creation journey is documented in [Development](docs/DEVELOPMENT.md);
shared Conversation UI for compatible startup entries and installed exports is
documented in [Clients](docs/CLIENTS.md#agent-interfaces-product-direction).
The same bundle mechanism is the unit of exchange with another compatible
machine. A composition's receiver supplies and authorizes local resources;
transferring behavior does not implicitly transfer private data or a running
execution. Explicitly selected data and history can also be exchanged as bundles
under their own access and restoration contracts.

## Interaction and lifetime

An agent can present a conversation, a dedicated visual interface, a callable
entry, background behavior, or a combination. A reflection agent's background
role and a tracker's visual interface do not require separate product categories.

Conversation UI is a shared interaction mode for any agent that supports it.
An agent's role does not select or own a special chat mechanism: the personal
assistant, a development agent, and a tutor can use the same conversation
interface. Another agent may provide only a graphical UI, combine both, or work
without a human-facing interface. Supported interaction capabilities determine
how the client presents an agent; conversation is not mandatory for an agent.

The launcher represents installed public agents. The shared Home and taskbar
shell separates that launcher from open retained instances, regardless of whether
they use conversation or graphical UI. One installed agent can have several
independent instances. Opening an existing instance and starting another remain
distinct actions, as do presenting another window and starting another instance.
Current opening behavior and evidence belong to the client and manifest contracts;
the shell does not establish the separately proposed external-harness support.

Separate reusable definition, installed capability, agent instance, concrete execution, retained
conversation, interface, and host resource. An installed tracker can remain
useful for months while its individual operations finish. Opening a page,
reading saved records, or waiting for an event need not invoke a model. A model
runs when the selected behavior requires its capabilities.

People should be able to close an interface, stop current work, or change an
agent without accidentally losing their records. Each action needs a clear
effect on background work and data. Finite work limits remain in force;
ongoing availability is not a recursive agent loop with endlessly renewed limits.
The underlying ownership and lifetime requirements are in
[Resources](docs/RESOURCES.md#separate-lifetimes).

## Two ways to extend the environment

A person should be able to expand the same environment in two complementary
ways:

| User intent | Result |
| --- | --- |
| "Teach my assistant to review project notes before planning." | A library extends the personal assistant's available routines and behavior. The person continues through the same assistant. |
| "Create an agent that maintains the commitments for this project." | A separate agent receives its own composition, task state, selected models, and permitted resources. It can be used through the assistant or a suitable dedicated interface. |

Both results can be created for the person or installed ready-made. A library
can be reused by the personal assistant and by additional agents. An agent can
delegate to another agent through an explicit integration.

These are compositional relationships, not a fixed hierarchy in which every
operation must pass through the personal assistant. Each agent uses the machine
resources granted to it. Adding a library makes behavior available; connecting
that behavior to an agent and granting resource access are explicit choices.

## Skills selected during execution

**An agent should be able to decide which available skills to activate while
working.** The user can install a library once; the agent uses its routines when
the task calls for them. Selection can happen after new information arrives,
without requiring the person to assemble every dependency into the initial prompt.

The intended interaction follows progressive disclosure:

1. Discover the available skills and enough about their purpose to select one.
2. Decide that a skill is relevant to the current work.
3. Load its instructions and the supporting resources needed for that work.
4. Apply those instructions and invoke the appropriate routines and tools.

A routine can be offered as a skill, and a skill can guide the use of several
routines from a library. Skill activation means presenting guidance and already
granted callable interfaces to the current agent. Calling a native routine still
follows its callable contract; reading guidance creates no independently working agent.
The same library can serve the personal assistant and other agents.

For example, while preparing a project plan, the assistant can discover a
commitment-review skill, load its guidance, and invoke the relevant extraction
and classification routines. For a task that does not need that review, its full
instructions need not enter the model's context.

The user's DLL analogy explains choosing reusable capabilities during execution.
Berry calls this skill discovery and activation; it does not adopt binary
linking or an OS module format. The Agent Skills format is the reference for
skill packaging and disclosure. Its mapping to Berry's routine calls and
composition uses the general [addressed content contract](docs/CONTENT.md).
The native foundation reads ordinary values and retains selected references;
callable interfaces are a projection of known content and existing grants.
It has no separate skill source kind, activation Tool, or active-skill state.
Supported Agent Skills imports map into that foundation through the
[package contract](docs/PACKAGES.md); importing content neither executes it nor grants access.

Preparation, selected membership, content presentation and invocation remain
distinct. Skill activation in this product sense is not Component activation.
Neither presentation nor package membership manufactures authority. Recording,
dependency and update requirements belong to
[Bundles](docs/BUNDLES.md#preparation-selection-content-presentation-and-invocation).

## Agents that work in the background

An agent can have its own work and lifecycle independently of the active
conversation. A reflection agent is the agreed example: the person connects it
to permitted observations and context, selects its models, and defines when it
should act. It can assess completed work and produce conclusions or proposals
for the personal assistant within its granted scope.

Background work can wait for configured events and run when needed. It does
not require continuous inference or a permanently active execution. Trigger
policy and reflection criteria belong to the agent composition; the machine
supplies common resource and execution guarantees under declared limits.

The reflection agent can itself activate skills and reuse library routines.
Another agent might invoke the same assessment routine during a task. Independent
behavior is composed as an agent; routines, skills, models, and tools remain its
reusable components. Background operation is a role an agent can take, not a
separate product entity called a service.

## Models are resources for every agent

**Agents created inside Berry can use the model catalog directly through the
machine's contracts. Catalog access is not reserved for the personal assistant.**

An agent can use different models for different operations: generation,
classification, interpretation of media, or other supported capabilities. A
reusable routine can select a particular configured model or declare the
capabilities it needs. The machine supplies compatible connections and respects
the selected settings and permissions.

For example, an agent could use one model to perform a task and another to
assess whether the observed result satisfies its criteria. A library can make
that composition reusable across several agents. Choosing a generation model
for the assistant does not require every child routine or separate agent to use
that same model.

Changing a supported model should preserve the person's agent definitions,
permitted context, and work. Compatibility and acceptable task quality must be
checked for the selected model, settings, routines, tools, and representative
inputs. Structural compatibility and lifecycle support are separate from task
quality. An existing accepted call retains its recorded selection; a model
change has an explicit effect on subsequent work.

External agents may bring their own model connections. Their use of Berry's
catalog depends on the integration's supported controls. The product must make
that distinction understandable instead of promising substitution that an
external harness cannot perform.

## Native composition and external agents

Native agents use Berry's routine format, reusable libraries, and callable
contracts. Natural-language instructions express model-directed behavior;
code expresses exact procedures and conditions. Both participate in the
machine's recorded execution and resource rules. The format describes reusable
capabilities and dependencies; it does not introduce an executable language
inside configuration.

A reusable task composition illustrates the boundary:

1. Invoke the worker routine with the task and its acceptance criteria.
2. Supply the result and relevant observed evidence to a completion classifier.
3. Apply the declared decision rule: accept the result, continue with feedback,
   or return the unresolved condition within the granted limits.

The routine and classifier can be replaced with compatible components. The
composition owns the questions and decision rule. The machine owns scheduling,
parallel calls, permissions, limits, cancellation, and recording. A classifier's
judgment remains evidence; it does not independently prove an external action
succeeded. Task verification is one library use case, not a mandatory loop for
all agents.

External agents retain their own internal implementation. Berry connects their
available invocation, input, output, progress, and lifecycle capabilities. The
integration must state which work can be observed, cancelled, or resumed, and
which state remains external. A user can employ such an agent without first
rewriting it in Berry's routine format.

The discussion named Codex, Claude Code, Hermes, and OpenClaw as possible
external agents. These are user-nominated integration candidates, not a list of
implemented or verified integrations. Selection and acceptance of an integration
remain separate work.

## Creating capabilities from within Berry

The means of creation are themselves agents, routines, models, and tools running
in the environment. A development agent supplied by the startup bundle knows
the native format, available libraries, build tools, and machine contracts.
Authors can also work directly with the native format and code.

Opening that agent uses its supported interface. If it supports conversation,
the shared Conversation UI presents its conversation independently of the
personal assistant's continuing chat. Development does not require a special
chat mechanism. The IDE comparison is the user's analogy for entering a work
session. The target journey is:

1. Open the development agent and describe the desired outcome and constraints.
2. Reuse available libraries and create the needed routines, code, and interface.
3. Build with the same mechanism used for the startup bundle; inspect behavior,
   resource requirements, model choices, and conditions for action.
4. Run a bounded trial and inspect actual results, including failures.
5. Install and launch the resulting agent in this same machine, or connect the
   library to an existing agent.
6. Use the result through its conversation, visual interface, callable entry,
   or configured background behavior without leaving Berry.
7. Return to development, change the source, rebuild, and deliberately apply the
   update while preserving user data and respecting active work.

The person should review outcomes and meaningful choices without needing to
understand the implementation language. Creation should leave a reusable,
inspectable agent or library that can be invoked again and changed deliberately.
Extending the assistant changes its composition under the machine's rules;
it does not automatically expand authority or rewrite accepted history.

For example, a person creates a nutrition tracker with a web interface, retained
records, and routines that interpret food photographs through suitable catalog
models. Viewing or manually editing records uses deterministic behavior; adding
a photograph starts the relevant model operation. Its completion does not end
the availability of the tracker. The same environment supports creating and
hosting a simple site whose ordinary use requires no model calls, or a monitor
that supplies observations to another agent. These are target scenarios, not
claims of delivered hosting or interface installation.

## A concrete user journey

The following is a target experience, not a report of delivered functionality.

> "Extend my assistant so that, when I ask for a project review, it reads my
> notes, finds unresolved commitments, and prepares questions for planning."

The assistant proposes a library of routines for reading the selected sources,
extracting commitments, assessing their state, and preparing the review. The
person chooses the project folder and confirms the intended behavior. The
composition selects suitable configured models for extraction and assessment.

Berry tries the review against a chosen set of notes. The person can inspect
the source behind each commitment, correct a mistaken interpretation, and ask
for a change such as separating their commitments from other people's. The
library becomes part of the assistant's available behavior.

Later the person asks:

> "Use the same review routines in a separate agent for another project, with
> its own sources and a view of open commitments."

The new agent reuses that library with different resources and configuration.
The person can change its supported models without changing the assistant's
models. Sharing the agent or library shares its reusable behavior; recipients
connect their own data and credentials. Recurring execution can be added when
a supported trigger and its lifecycle are explicitly configured and verified.

## What must make this useful

The intended early user is someone who wants to delegate several kinds of
ongoing work and adapt them to personal circumstances. Authors and technically
capable users supply reusable agents and libraries; ordinary use should not
depend on each person maintaining that implementation themselves.

| Product outcome | Evidence needed |
| --- | --- |
| Extend the assistant | A person installs or creates a library, uses it from the continuing assistant, and changes its behavior successfully. |
| Activate a skill when needed | An agent discovers and activates relevant guidance during work, including after new evidence arrives; unrelated skill bodies stay out of context. |
| Create another agent | The person reuses existing routines with separate sources and a useful interface where needed. |
| Start from a built bundle | The same machine loads a different declared main agent and supporting capabilities without embedding their behavior in Control. |
| Develop and use inside Berry | A separate development session produces a tested agent, launches it in the environment, and iterates while preserving its data. |
| Use deterministic behavior | A created interface reads and edits data, or serves a page, with no required inference; model operations run only when selected behavior needs them. |
| Use a background agent | A reflection agent waits for a configured event, reviews permitted evidence, and delivers a useful result without requiring an active conversation. |
| Use the shared model catalog | A created agent selects different models for distinct operations; a supported substitution preserves acceptable results. |
| Employ an external agent | One real integration performs useful work with visible progress and explicit lifecycle and resource boundaries. |
| Reuse personal context | A second agent requires less repeated explanation while accessing only the information granted to it. |
| Share a capability | Another person can install the agent or library and obtain a useful result with their own resources. |

Measure accepted results and the human effort of setup, review, correction, and
maintenance. Component counts and successful model calls alone do not establish
the product's value. The [product hypothesis](PRODUCT_HYPOTHESIS.md) owns the
market assumptions, comparison experiments, and business questions.

## Delivery boundary and open decisions

This frame establishes the destination. Detailed release sequencing remains in
the [implementation reference](docs/IMPLEMENTATION_REFERENCE.md#7-implementation-order-and-decision-gates).
The earlier decision to postpone external harness implementation remains in
force; its inclusion here preserves the product scope without scheduling that
integration now.

Installation and distribution formats, skill activation and its mapping to
native routines, library dependency management, creation and evaluation UX,
background triggers, external integration selection, and supported agent
interfaces need concrete scenarios and their own contracts.
The build requirements and legacy comparison live in [Bundles](docs/BUNDLES.md).
The computer capabilities beneath agents, lifecycle distinctions, initial site/
tracker/monitor witnesses, and broader scenario review live in
[Resources](docs/RESOURCES.md). Conceptual coverage of those scenarios does not
prove universal performance, correctness, or implemented support.
The first product proof should follow a complete user journey through extension,
reuse, and a supported model change. A broad marketplace, every external agent,
and distributed hosting are not prerequisites for that first proof.

The [manifesto](MANIFESTO.md) governs the machine's standing guarantees.
[Assembly](docs/ASSEMBLY.md), [Tools](docs/TOOLS.md),
[Model catalog](docs/MODEL_CATALOG.md), [Assistant](docs/ASSISTANT.md), and
[Clients](docs/CLIENTS.md) govern their respective implementation boundaries.
