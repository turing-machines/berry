# Generative AI market trajectory and Berry's strategic options

Research cutoff: **2026-09-26**. Forecast checkpoints: **2027-03-26** and
**2027-09-26**. Sources accessed on 2026-09-26.

Status: dated research and conditional forecasts, not an adopted roadmap or a
claim about delivered Berry functionality. The [product frame](../PRODUCT_FRAME.md)
and [direction](DIRECTION.md) remain the governing product decisions. This report
supports the tests in the [product hypothesis](../PRODUCT_HYPOTHESIS.md).

## Assessment

The strongest interpretation of the evidence is a progression from accessible
conversation, through creation and assisted work, toward delegated tasks and
environments that retain context between tasks. These layers accumulate: a new
agent interface does not imply that people stop asking questions or writing in
chat. The dated releases and usage evidence below establish the progression;
its continuation is a forecast.

The commercial opportunity is increasingly specific: complete useful work with
an acceptable amount of setup, review, correction, and expense. Model capability
is necessary, but a benchmark score, an impressive demonstration, or a long
execution does not establish that outcome. Revenue evidence is substantial in
some categories; evidence of broad organization-level financial improvement is
more uneven.

For Berry, a promising hypothesis is a user-owned working environment in which
several useful agents reuse permitted context and capabilities, survive supported
component changes, and require progressively less setup. Memory, skills, multiple
models, and an agent builder are already documented by competitors. They are
ingredients, not demonstrated differentiation. Berry's opportunity must be
proved through the user's whole journey and against those alternatives.

## Scope and evidence rules

This is a global product and business trajectory centered on generative AI for
individuals, developers, and knowledge-work teams. It includes model economics,
open models, distribution, media, and private deployment. It is not a complete
census of regional markets, a semiconductor forecast, a robotics forecast, or
a valuation model. Russian-language demand, payment access, and local
distribution have not been separately validated.

Evidence is separated into four kinds:

- **Release or documentation:** establishes an announcement, a documented
  interface, or stated availability. It does not establish production reliability.
- **Observed or reported adoption:** distinguish paid seats, active users,
  annualized revenue, actual period revenue, and vendor-selected case studies.
- **Study:** retain its task population, observation dates, and limitations.
  A survey and a controlled experiment answer different questions.
- **Inference or forecast:** an interpretation of the evidence, with a stated
  way to revise it. Confidence labels below are judgments, not measured odds.

The sources are product owners, original research organizations, published
financial releases, and maintainers' documentation. Vendor financial claims
remain attributed. This research did not perform a hands-on comparative trial
or customer interviews. Public evidence is disproportionately available from
English-language sources and large suppliers; that limits market coverage.

## Reference points: what changed, and why it matters

Dates identify the cited event, not necessarily general availability. The final
column is this report's interpretation, not a measured consequence of the release.

| Date | Checked event | Interpretation |
| --- | --- | --- |
| 2022-11-30 | OpenAI released ChatGPT as a free research preview with a conversational interface and explicit reliability limitations. [Announcement](https://openai.com/index/chatgpt/) | Natural language became an accessible product interface; the initial unit of value was an answer or draft. |
| 2023-03-14 | GPT-4 was introduced through ChatGPT and API access. [Announcement](https://openai.com/index/gpt-4/) | Greater capability enlarged the range of plausible professional uses. It did not remove the need for checking. |
| 2023-03-16 | Microsoft announced Microsoft 365 Copilot across its productivity applications and organizational context. [Announcement](https://blogs.microsoft.com/blog/2023/03/16/introducing-microsoft-365-copilot-your-copilot-for-work/) | Existing applications and distribution became an important route to adoption. |
| 2023-03-28 | Yohei Nakajima published a task-driven autonomous-agent prototype using GPT-4, Pinecone, and LangChain. [Creator's account](https://yoheinakajima.com/task-driven-autonomous-agent-utilizing-gpt-4-pinecone-and-langchain-for-diverse-applications/) | Task creation, prioritization, and execution loops were already being explored. This was a prototype, not proof of dependable autonomous work. |
| 2023-06-13 | OpenAI added function calling to supported API models. [Announcement](https://openai.com/index/function-calling-and-other-api-updates/) | Structured proposals to invoke tools provided a reusable connection between generated language and actions. |
| 2023-07-18 | Meta released Llama 2 for research and commercial use under its license. [Announcement](https://about.fb.com/news/2023/07/llama-2/) | Open weights made provider-independent deployment a more concrete option. Licensing and operating costs still mattered. |
| 2023-11-06 | OpenAI introduced GPTs combining instructions, knowledge, and capabilities. [Announcement](https://openai.com/index/introducing-gpts/) | Customization and distribution of behavior became a product surface, beyond a single general chat. |
| 2023-11-06 | OpenAI's Assistants API beta included Retrieval, Code Interpreter, function calling, and retained threads. [Developer announcement](https://openai.com/index/new-models-and-developer-products-announced-at-devday/) | Connecting private documents and executable tools was already becoming a managed service. Retrieval was not invented by this release. |
| 2024-01-10 | The GPT Store launched; OpenAI reported more than three million GPTs created. [Announcement](https://openai.com/index/introducing-the-gpt-store/) | Creation volume demonstrated supply. It did not establish retention, creator earnings, or demand for every creation. |
| 2024-02-15 | Google announced Gemini 1.5 with long-context and multimodal capabilities in an initial limited release. [Announcement](https://blog.google/innovation-and-ai/products/google-gemini-next-generation-model-february-2024/) | Larger working context made more extensive source material usable, without itself solving relevance or memory quality. |
| 2024-05-13 | OpenAI introduced GPT-4o and demonstrated more immediate multimodal interaction, with capabilities rolling out in stages. [Announcement](https://openai.com/index/hello-gpt-4o/) | Voice and visual interaction widened the interface beyond typed prompts. |
| 2024-06 | Anthropic introduced Claude 3.5 Sonnet and Artifacts for working on generated content beside the conversation. [Announcement](https://www.anthropic.com/news/claude-3-5-sonnet) | Editable work products became part of the interaction, rather than only text to copy elsewhere. |
| 2024-09-12 | OpenAI introduced the o1 reasoning approach and preview models. [Research account](https://openai.com/index/learning-to-reason-with-llms/) | Spending more computation during inference became an explicit route to improved problem solving. |
| 2024-10-22 | Anthropic released computer use in public beta. [Engineering account](https://www.anthropic.com/news/developing-computer-use) | Agents could attempt tasks through existing graphical applications; reliability remained a separate issue. |
| 2024-11-25 | Anthropic announced the Model Context Protocol. [Announcement](https://www.anthropic.com/news/model-context-protocol) | Shared tool and data connections became an ecosystem concern. A connection protocol is not a portable complete agent. |
| 2025-01-20 | DeepSeek released R1; the main model repository documents available weights and its license. [Dated changelog](https://api-docs.deepseek.com/updates/), [repository](https://github.com/deepseek-ai/DeepSeek-R1) | Reasoning capability and deployment choice expanded beyond the leading US closed-model products. |
| 2025-02-02 | OpenAI introduced deep research for multistep web investigation and reports. [Announcement](https://openai.com/index/introducing-deep-research/) | A bounded assignment with a substantial deliverable became a consumer-facing agent product. |
| 2025-02-24 | Anthropic introduced Claude Code in a limited research preview. [Announcement](https://www.anthropic.com/news/claude-3-7-sonnet) | Repository access, edits, commands, and tests formed a concrete environment for delegated software work. |
| 2025-03-11 | OpenAI released the Responses API, built-in tools, and Agents SDK. Its description of agents includes systems that “independently accomplish tasks on behalf of users.” [Announcement](https://openai.com/index/new-tools-for-building-agents/) | Agent construction acquired supported provider tooling; the idea itself preceded these products. |
| 2025-04-09 | Google announced A2A for agent interoperability. [Announcement](https://developers.googleblog.com/a2a-a-new-era-of-agent-interoperability/) | Cross-agent communication joined tool connectivity as an explicit boundary. Neither automatically transfers authority or persistent state. |
| 2025-04-29 | Qwen released Qwen3, including open-weight models with thinking and non-thinking modes. [Team announcement](https://qwenlm.github.io/blog/qwen3/) | Chinese model development contributed both capability competition and options for independent deployment. |
| 2025-05-16 | OpenAI introduced cloud Codex with isolated environments for software tasks. [Announcement](https://openai.com/index/introducing-codex/) | Delegation could proceed asynchronously and in parallel, with work returned for review. |
| 2025-05-20 | Google announced Veo 3 with generated audio and video. [Announcement](https://blog.google/innovation-and-ai/products/generative-media-models-io-2025/) | Creative generation developed its own valuable product trajectory, alongside coding and office work. |
| 2025-06-09 | Apple announced developer access to an on-device foundation model; its technical report describes both device and server models. [Research account](https://machinelearning.apple.com/research/apple-foundation-models-2025-updates) | Local and cloud computation can coexist within one product. Local inference does not imply that every task fits on a device. |
| 2025-07-17 | OpenAI introduced ChatGPT agent, combining research and action capabilities with browser and terminal access. [Announcement](https://openai.com/index/introducing-chatgpt-agent/) | Research, artifact creation, and interaction with applications began converging in one delegated workflow. |
| 2025-10-06 | OpenAI introduced apps in ChatGPT and an Apps SDK preview. [Announcement](https://openai.com/index/introducing-apps-in-chatgpt/) | Chat became a distribution and interaction surface for third-party applications. |
| 2025-10-16 | Anthropic introduced Agent Skills: folders containing “instructions, scripts, and resources.” [Announcement](https://claude.com/blog/skills), [format](https://agentskills.io/home) | Reusable procedural knowledge became a packaged capability. Installation alone does not prove useful behavior. |
| 2025-12-09 | Anthropic announced the donation of MCP to the Agentic AI Foundation under the Linux Foundation. [Announcement](https://www.anthropic.com/news/donating-the-model-context-protocol-and-establishing-of-the-agentic-ai-foundation) | Integrated vendor products and shared open boundaries are developing simultaneously. |
| 2026-01-12 | Claude's release notes record the Cowork research preview for eligible macOS users. [Release notes](https://support.claude.com/en/articles/12138966-release-notes) | Delegation through files, tools, and a work environment extended beyond coding-specific products. |
| 2026-02-02 | OpenAI introduced the Codex app for managing agent work; its later update records Windows availability. [Announcement and update](https://openai.com/index/introducing-the-codex-app/) | Managing several assignments became a first-class interface problem. |
| 2026-03-17 | Mistral announced Forge for enterprises developing models around their own knowledge. [Announcement](https://mistral.ai/news/forge/) | Enterprise control and customization remain a competing product direction, alongside general hosted assistants. |
| 2026-04-22 | OpenAI documented workspace agents in research preview, including recurring work, shared setup, tools, and skills. [Product guide](https://developers.openai.com/cookbook/articles/chatgpt-agents-sales-meeting-prep) | Repeated work and organizational context are already product features, not merely a forecast for next year. |
| 2026-05-19 | Google announced further AI Mode capabilities in Search, including agents for information monitoring and action. [Announcement](https://blog.google/products-and-platforms/products/search/search-io-2026/) | Agent behavior is being distributed through an established discovery interface; individual features have rollout limits. |
| 2026-07-29 | Google announced expansion of Gemini Spark to Pro subscribers in India, with a staged rollout and cloud background work. [Regional announcement](https://blog.google/intl/en-in/company-news/technology/introducing-gemini-spark-your-247-personal-ai-agent-in-country/) | Personal background assistance is a current competitive offering. This announcement does not establish worldwide availability. |
| 2026-09 snapshot | Current OpenAI documentation describes the GPT-6 family, asynchronous tool calls, and mid-turn steering. Anthropic documents Fable and Mythos 5.1 with different availability. [OpenAI guide](https://developers.openai.com/api/docs/guides/latest-model), [Anthropic release](https://www.anthropic.com/claude-fable-and-mythos-5-1) | Model changes affect interaction and orchestration contracts as well as output quality. Product access and measured usefulness must still be checked independently. |

The recurring pattern is a reduction in the distance between intention and a
work product: asking, drafting, editing, operating tools, completing a bounded
assignment, then repeating useful work with retained context. This is a useful
trajectory for reasoning, not a claim that every customer follows the sequence.

## Demand, money, and the gaps between them

These observations measure different things. They must not be added into a
single market-size estimate: infrastructure spending, model spending, software
revenue, and customer spending can count the same economic chain repeatedly.

| Evidence and observation period | What the source reports | What it can and cannot establish |
| --- | --- | --- |
| Consumer ChatGPT usage study, published September 2025 | Approximately 700 million weekly active users by July 2025; guidance, information, and writing made up roughly three quarters of conversations. [OpenAI's research](https://openai.com/index/how-people-are-using-chatgpt/) | Broad consumer utility in the studied period. This is not the composition of the entire AI market in September 2026. |
| Microsoft results released 2026-07-29 | More than 30 million paid Microsoft 365 Copilot seats. [Financial release](https://www.microsoft.com/en-us/investor/earnings/fy-2026-q4/press-release-webcast) | Substantial paid organizational distribution. Seats do not measure daily usage or attributable customer profit. |
| Anthropic announcement, 2026-02-12 | Claude Code run-rate revenue exceeded $2.5 billion; enterprise use accounted for more than half. [Company disclosure](https://www.anthropic.com/news/anthropic-raises-30-billion-series-g-funding-380-billion-post-money-valuation) | A dated commercial signal for coding agents. Annualized run rate is not revenue already earned over a year, profit, or the latest September figure. |
| Lovable anniversary, 2025-11-18 | The company reported $200 million ARR one year after launch. [Company disclosure](https://lovable.dev/blog/one-year-of-lovable) | Willingness to pay for creating software with AI exists at meaningful scale. It does not establish the survival or profitability of the software created. |
| Salesforce results, 2026-08-26 | Agentforce ARR exceeded $1.5 billion; the definition had expanded to include further AI offerings. [Financial release and metric definition](https://www.salesforce.com/news/press-releases/2026/08/26/fy27-q2-earnings/) | Enterprise AI commercialization, with a changing reporting boundary. Treating the number as a pure, consistently defined autonomous-agent series would mislead. |
| NVIDIA quarter ending 2026-07-26 | $96.2 billion total revenue, including $89.0 billion Data Center revenue. [Financial release](https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-second-quarter-fiscal-2027) | Large infrastructure demand. Data Center revenue is not an application-market estimate or proof of downstream return on investment. |
| McKinsey survey, fielded May–June 2026 | 80% reported improved personal productivity, while 37% reported enterprise-level EBIT impact; 20% cited AI costs as a scaling constraint. The survey covered 1,719 participants. [Original survey](https://www.mckinsey.com/capabilities/quantumblack/our-insights/the-state-of-ai) | Self-reported individual and organizational outcomes differ. This is not a causal measurement of AI's effect on company earnings. |
| RevenueCat 2026 report, principally 2025 app data | In its subscription-app sample, median 12-month retention for monthly subscriptions was 6.1% for AI apps versus 9.5% for non-AI apps. [Report and methodology](https://www.revenuecat.com/state-of-subscription-apps) | Monetization and staying subscribed are different tests. These are subscription cohorts in RevenueCat's sample, not all AI users or all enterprise products. |
| Intercom Fin pricing documentation, June 2026 | $0.99 per billable outcome, with outcomes including defined resolutions or qualifying procedure handoffs. [Pricing definition](https://fin.ai/help/en/articles/13975800-fin-pricing-outcomes) | Outcome billing is an existing business model. A billed outcome need not mean all human work disappeared; the acceptance definition matters. |

The strategic inference is that demand is real but uneven. Coding, software
creation, office distribution, and customer-service workflows have distinct
commercial evidence. A general-purpose agent launch should not borrow their
revenue or retention assumptions without testing its own customer and task.

## Capability is advancing; useful delegation still needs measurement

Stanford's 2025 AI Index reports that the inference price for a fixed
GPT-3.5-level benchmark threshold fell from $20 to $0.07 per million tokens
between November 2022 and October 2024. This is a comparison at a specified
capability threshold, not a universal price curve for all frontier tasks.
[Research summary](https://hai.stanford.edu/ai-index/2025-ai-index-report/research-and-development)

More ambitious work can consume the savings. Anthropic's account of its research
system reports roughly four times chat token use for agents and fifteen times
for multi-agent systems in its experience. Those are workload-specific
observations, not constants to put into every business plan.
[Engineering account](https://www.anthropic.com/engineering/multi-agent-research-system)

There is direct evidence against equating access with productivity. METR's
early-2025 randomized study involved 16 experienced open-source developers and
246 tasks in familiar repositories; access to the studied AI tools increased
completion time by 19%. Its February 2026 follow-up explains why selection and
measurement difficulties prevented a clean updated estimate. The 2025 result
does not establish that present-day coding agents always slow developers down.
[Original experiment](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/),
[follow-up](https://metr.org/blog/2026-02-24-uplift-update/)

METR's task horizon is based on the duration of tasks for human experts at a
specified model success rate. It is not the duration an agent can safely run
unattended. The evaluation's task distribution also limits generalization to
messy organizational work. Extrapolating its curve directly into a date for
replacing whole occupations would exceed the evidence.
[Metric and limitations](https://metr.org/time-horizons/)

For a product decision, use this accounting identity as a measurement plan:

> Total cost per accepted result = model and tool spending + execution and
> integration costs + human setup, review, correction, and recovery costs,
> divided by the number of results accepted under a predefined quality standard.

Track elapsed time separately from human time. A slower unattended process can
save human effort; a fast response can still require extensive checking. Record
failures and abandoned tasks, so a system does not appear efficient merely by
excluding its expensive unsuccessful work.

## Forces likely to shape the next stage

The following are analytical hypotheses drawn from the preceding evidence, not
independently measured laws of the market.

### 1. Software creation expands; operation becomes the harder product

If more people can produce an application, the number of possible applications
can grow faster than people's ability to configure, maintain, and trust them.
Lovable and coding-agent revenue support demand for creation; they do not yet
prove this maintenance opportunity. A stronger product hypothesis is creation
plus continued useful operation: adapting to changed data, repairing failures,
maintaining permissions, and preserving the person's work.

This favors a short journey from a user's recurring problem to a working,
inspectable capability. It weakens differentiation based only on generating a
first demo. A useful test is whether the user still relies on the created
application after its first source, model, or requirement changes.

### 2. Context becomes operational state, not merely a larger prompt

Retained documents, current commitments, permissions, corrections, and unfinished
work have different meanings. A product needs to distinguish a user's current
instruction from an old observation and a proposed action from an accepted one.
Larger context windows can help process material, but they do not establish its
freshness or authority.

The opportunity is better continuity with less user repair. The risk is memory
that confidently preserves stale or false assumptions. Measure correction effort
and task quality, not stored bytes or the number of remembered facts. This is a
product hypothesis; the competitive table below shows that memory itself is
already available elsewhere.

### 3. Distribution and existing context favor integrated products

The Microsoft, Google, and OpenAI releases above place AI in office applications,
search, and existing conversations. A new independent product therefore needs
an entry point valuable enough to justify another installation and another
relationship with user data.

Possible entry points include a repeated professional workflow, independent
deployment, a reusable specialist capability, or a substantial reduction in
cross-tool setup. None is established merely by describing a general platform.
For Berry, the user should encounter an immediate useful result before needing
to understand the machine architecture.

### 4. Open boundaries and integrated environments can both grow

MCP, Agent Skills, open weights, and the vendor work environments are not
mutually exclusive futures. Open connections can enlarge the market for an
integrated product; a nominally portable package can still depend on proprietary
tools, user identity, or a particular model's behavior.

Assess portability in separate layers: format, tool connection, execution
behavior, retained data, resource binding, and evaluated task quality. Compatible
syntax does not establish all of them. The likely contest is over how easily a
person can assemble and keep useful capabilities, not simply whether a product
advertises an open protocol.

### 5. Global competition supports a mixed deployment market

Llama, DeepSeek, Qwen, Apple's device models, and Mistral's enterprise offering
show distinct sources of model supply and deployment choice. They do not prove
equal quality, equal availability in every country, or that private deployment
is cheaper at every scale. The defensible forecast is continued coexistence of
hosted frontier models, smaller specialized models, and local/private execution.

For a small application company, owning a foundation model is not required by
this evidence. An alternative is owning the workflow, accepted-result tests,
and user relationship while selecting suitable model resources. This remains
an economic choice to validate on actual workloads.

### 6. More capability does not automatically remove orchestration costs

Improved models can make some elaborate prompts and routines unnecessary.
OpenAI's September 2026 guidance explicitly recommends revisiting skills and
prompts for GPT-6 Astra. That is vendor guidance about its model, not proof that
all workflow code has become obsolete.
[Current guidance](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)

The strategic implication is to keep replaceable model-directed behavior apart
from the durable requirements of accepting work, enforcing authority, retaining
state, and recording results. Avoid investing in elaborate planning logic whose
only justification is one model's temporary weakness. Retain a mechanism when a
demonstrated task or guarantee needs it.

## Competitive boundaries as of the cutoff

This is a comparison of documented scope, not a quality ranking. The research
did not independently run these products. An omitted capability is **not** a
claim that the product lacks it.

| Alternative | Primary-source evidence | Implication for Berry |
| --- | --- | --- |
| OpenAI's ChatGPT and Codex environments | Current documentation presents plugins as “packages people discover, install, share, and publish,” combining capabilities across supported surfaces. [Plugin architecture](https://developers.openai.com/plugins/concepts/plugins) | Installing and sharing packaged capabilities is already competitive territory. A plugin directory alone does not distinguish Berry. |
| Migration into ChatGPT | Official documentation describes importing supported settings, skills, plugins, projects, and recent work from other agents, with source and surface limits. [Import guide](https://learn.chatgpt.com/docs/import) | Continuity and migration are already being addressed by a major vendor. Berry must demonstrate its exact supported transfer and substitution journey, not claim exclusive interest in portability. |
| Claude and Cowork | Claude documents plugins that package skills, connectors, and other capabilities, with differences by product surface. [Plugin guide](https://support.claude.com/en/articles/13837440-use-plugins-in-claude) | A personal or organizational working environment is not an unoccupied category. |
| OpenClaw | Its documentation describes a self-hosted assistant with persistent context, messaging interfaces, tools, and model choice. [Maintainer FAQ](https://docs.openclaw.ai/help/faq/what-is-openclaw) | Local control, multiple models, and a persistent assistant are not sufficient differentiation. Compare setup, maintenance, recovery, and accepted work. |
| Hermes Agent | Maintainer documentation describes memory, reusable skills, and deployment options; Bot Mode gives named agents their own configuration and retained work on the owning machine. [Overview](https://hermes-agent.nousresearch.com/docs/), [Bot Mode](https://hermes-agent.nousresearch.com/docs/user-guide/bot-mode) | Learning reusable behavior and managing more than one personalized agent are direct comparison points. |
| LangGraph | Persistence documentation provides checkpoints for execution threads and stores for information across threads. [Documentation](https://docs.langchain.com/oss/python/langgraph/persistence) | Durable execution mechanisms already exist in frameworks. Berry must justify its end-to-end composition and user experience, not persistence in isolation. |
| Existing workflow products | Microsoft 365 Copilot, Google's Search and Gemini products, and customer-service agents enter through established tasks and data, as documented above. | The baseline is often the user's existing software with AI added. Comparison only against an empty chat or manual prompting would be too weak. |

The strongest threat is that integrated suppliers cover enough of the complete
journey that users do not want another environment. The strongest opening is
that users with several specialized capabilities still face repeated setup,
fragmented context, maintenance, and dependence on particular providers. The
research establishes the competitive pressure; the size and willingness to pay
of the second group remain unverified.

## Forecast to March 2027 and September 2027

These are directional forecasts from the 2026-09-26 cutoff. “High” means several
independent product and commercial signals support continuation; “medium” means
the enabling capability is visible but adoption or economics are less clear.
No exact model release, market share, or revenue growth is predicted.

| Category | By 2027-03-26: six-month base case | By 2027-09-26: twelve-month base case | Confidence and revision signal |
| --- | --- | --- | --- |
| Coding and software creation | More work is assigned as repository tasks and reviewed as changes; creation tools compete on finishing and maintaining applications. | Reliable operation, integration, and maintenance account for more of differentiation than first-demo generation alone. | **High** for continued delegation; **medium** for the shift in differentiation. Weaken if matched tasks do not reduce total human effort or paid cohorts stop renewing. |
| Knowledge-work agents | Research, document, spreadsheet, and presentation work increasingly arrives as an inspectable deliverable with sources and intermediate state. | Recurring workflows with explicit exceptions become more useful for selected roles; human review remains material where acceptance is ambiguous. | **High** for product supply; **medium** for broad paid habit. Weaken if review and correction erase savings on recurring real tasks. |
| Personal working environments | Memory, skills, file access, and background tasks become more common comparison criteria across established assistants. | Some users rely on a persistent environment for several related jobs; convenience competes with control and transferability. | **Medium** for sustained multi-job use. Weaken if users retain only occasional chat use or abandon additional capabilities after setup. |
| Vertical workflow software | Products with a narrow task and observable acceptance can sell a clearer outcome, particularly where integrations already exist. | A mix of software subscriptions, usage charges, and carefully defined outcome billing persists. | **Medium**. Weaken if support, review, and exception handling consume the margin or customers cannot agree what counts as completion. |
| Models and deployment | Hosted frontier models and open/private options continue improving at different cost and quality points. | More products use different models for different tasks; universal interchangeability remains an inappropriate promise. | **High** for continued variety; **medium** for economical routing in small products. Weaken if one supplier dominates the relevant task economics enough to make switching immaterial. |
| Skills, tools, and exchange | Reusable packages and standard tool connections become easier to find and install across participating products. | Value shifts toward packages that remain useful through updates, with clear dependencies and demonstrated behavior. | **Medium**. Weaken if formats fragment or users consistently prefer bespoke setup to maintained packages. |
| Voice, images, and video | Multimodal creation and voice interaction continue attracting attention and widening the interface. | The stronger commercial products connect creation to an existing production or customer workflow. | **High** for product activity; **medium** for retention and profitability. Weaken if continued usage depends primarily on novelty or expensive acquisition. |
| Evaluation and spending control | Teams paying for long or parallel work ask for clearer costs, progress, and acceptance checks. | Cost per accepted result and human supervision become more consequential buying criteria. | **Medium**. Weaken if capabilities become sufficiently cheap and reliable that these controls cease to affect buying decisions. |

“Popular” needs three separate tests: attention, repeat use, and payment. Video
demos or agent swarms can attract attention without producing a durable
subscription. Coding, recurring professional work, and useful software creation
have stronger commercial reference points in this research than a universal
unsupervised personal employee. This is a relative confidence judgment, not a
market-share measurement.

### Scenarios and what would change the recommendation

**Base case:** capability improves while reliability, context, integration, and
review remain meaningful costs. Delegation expands first where a result can be
checked. Berry's proposed opportunity is making several such capabilities easier
to establish and keep useful.

**Faster case:** models become substantially better at long, ambiguous tasks and
reduce correction costs on matched real work. Creation and orchestration become
easier to copy. Berry should place more weight on the user's retained work,
distribution, and continuity through changing components, while deleting model
workarounds that no longer help. This is not authorization for extra mechanisms.

**Slower case:** costs, errors, or weak retention constrain agent adoption despite
model improvements. Fewer, narrower workflows with explicit acceptance and human
review become the safer product bet. Berry should demonstrate one valuable
application before making a broad platform commercialization claim.

Frontier AI research could change the pace, but extrapolation requires care.
Anthropic's September 2026 account of its internal R&D categorization reports
increased AI participation while describing continuing human supervision. It is
an internal, organization-specific observation, not evidence that autonomous
research has eliminated human direction across the industry.
[Research account](https://www.anthropic.com/institute/measuring-pace-of-ai-development)

## Recommended direction for Berry

### Product proposition to test

> Create or install a useful agent, adapt it to your work, and keep that work
> useful as you add capabilities or change supported models.

This fits the accepted open-machine direction. The commercial reason to choose
Berry would be lower effort across creation, everyday use, adaptation, recovery,
and adding the next agent. Architecture enables that proposition but cannot
establish demand for it.

Start the product experiment with a technically capable independent professional
or small team handling one recurring, information-heavy job. This is a proposed
audience to investigate, not a validated segment. Client-project commitments,
evidence-backed research, or recurring project briefs are candidate jobs. Choose
among them from observed existing work, sufficient frequency, available data,
and a result the person can actually judge.

An illustrative sequence is a research agent that retains selected sources and
decisions, followed by a project-brief agent that reuses the permitted material.
The second agent must reduce repeated explanation and produce an accepted result.
This is a scenario for product validation, not a statement that its interfaces
or integrations have been delivered.

### Order of investment

1. **Complete and verify the agreed foundation.** Follow
   [Foundation review](FOUNDATION_REVIEW.md): content ownership, compilation and
   linking, durable admission, composition exports and requirements, and the
   common development journey. This research does not advance deferred process
   lifecycle, external harnesses, distributed hosting, or speculative scheduling.
2. **Prove one repeatedly useful agent.** Establish a real baseline, task
   acceptance, and full human effort. The user should be able to explain why
   they return without referring to Berry's architecture.
3. **Prove reuse through a second agent.** Test whether already established
   resources, libraries, and permitted context lower setup and maintenance.
   Two isolated useful agents would not by themselves establish this advantage.
4. **Prove a supported component change.** Preserve the user's work and evaluate
   the new model/settings/routine/tools combination. Record any repairs; do not
   hide them under an API-compatibility claim.
5. **Expand through maintained reusable solutions.** Add distribution and
   monetization breadth when people besides the original author can install,
   adapt, and keep an agent useful. A marketplace is a later demand hypothesis.

The research does not support making agent count, framework complexity, a large
catalog, or continual autonomous activity the next milestone. Each proposed
capability needs a specific user outcome and a home in the existing contracts.

### Initial comparative experiment

The existing product hypothesis proposes twenty participants over six weeks.
Those are practical pilot parameters, not a sample size that would establish a
population-wide effect. Conduct the experiment after the relevant foundation
and user journey are ready.

Before recruiting, define an accepted result and what would justify continued
investment. Use comparable recurring tasks in Berry, the user's current workflow,
and the applicable alternatives, including OpenClaw and Hermes. Record model
and product versions. Where practical, vary task order and use different but
matched tasks to reduce learning and carryover effects. Include failures,
abandonment, and help from Berry's developers in the accounting.

| Question | Measurement | Evidence against the proposition |
| --- | --- | --- |
| Does the first agent help? | Human minutes from setup through review and correction; accepted results; elapsed time. | Review, repair, or setup consumes the saved effort. |
| Does the user form a habit? | Completed recurring jobs and voluntary return by week, not merely sessions opened. | Use drops after the initial novelty or requires researcher prompting. |
| Does the second agent benefit from the environment? | Additional setup, repeated explanation, reused capabilities, and correction effort against a separate setup baseline. | Its effort is essentially independent of the first agent or shared context causes errors. |
| Can the user adapt it? | Successful ordinary changes and external assistance required. | Routine changes repeatedly become engineering projects. |
| Does model choice create practical value? | Quality, cost, latency, and human repair before and after one supported substitution. | The customer does not value switching, or repair outweighs its benefit. |
| Is a business plausible? | Actual payment or a concrete paid pilot; inference, tools, hosting, support, and refunds. | Positive feedback fails to convert to payment or support costs erase margin. |

Treat payment for the first agent as evidence for that application. Claim broader
platform value only when reuse, adaptation, sharing, or substitution creates
additional value. A successful technical demonstration is not a replacement for
this comparison.

### Monetization hypothesis

A subscription for a dependable working environment with transparent usage is
consistent with the present product hypothesis. Assess gross margin after tools,
inference, hosting, and support. Let customers understand whether a long task or
parallel work changes the bill.

Outcome billing is a candidate only where acceptance and exception handling are
clear enough to agree contractually. Fin demonstrates that such pricing exists;
it does not establish the right metric for Berry. Do not infer an unlimited-use
business from falling token prices, and do not assume an agent marketplace can
earn fees before it delivers distribution.

Open source, exportability, and user ownership can support trust and adoption.
Their contribution to conversion and retention remains a hypothesis. The durable
advantage to seek is useful accumulated work and lower effort, while keeping
exit possible under the published contracts.

## Research updates and decision triggers

Use this dated report as a baseline rather than continuously rewriting its
forecasts after events occur. A later review should preserve the earlier forecast,
record what happened, and explain the revision.

| Review point | Evidence to refresh | Decision it informs |
| --- | --- | --- |
| Next product-selection review | Interviews and observed work in the proposed initial audience; matched comparison with current alternatives. | Select a recurring job or reject the proposed segment. |
| By December 2026 | Current supplier capabilities and prices; pilot human effort, repeat use, and support costs where a pilot has started. | Narrow scope, continue, or change the initial application. |
| 2027-03-26 | Compare the six-month forecasts with releases, paid adoption evidence, retention, and matched task outcomes. | Increase investment only in capabilities showing useful adoption. |
| 2027-09-26 | Reassess the twelve-month forecasts and Berry's second-agent reuse, supported substitution, and unit economics. | Decide whether the platform hypothesis has evidence beyond a single application. |

Important disconfirming signals are: existing products already solve the chosen
job with less total effort; users do not want more than one capability; shared
context repeatedly harms quality; component choice provides little practical
value; or execution and support costs prevent a sustainable price. Each should
change the product hypothesis, even if the machine remains technically sound.

## Source audit and limits

- Historical announcements establish events, not continuous availability. Preview,
  regional, and later-update boundaries are identified where relevant.
- Current documentation is a 2026-09-26 snapshot; several linked pages are living
  documents and may change. This report has not archived their full contents.
- The Claude 3.5 Sonnet row uses a month rather than reconciling differing day
  labels in the announcement and historical release references.
- The AI Index price comparison uses its explicit endpoints, not the duration
  approximation elsewhere in its text. Fixed-threshold inference cost is kept
  separate from total agent cost.
- RevenueCat's monthly-subscription figures are used with their cohort scope;
  inconsistent weekly-retention figures appearing in different parts of the
  page are excluded.
- The McKinsey survey describes responses collected in May–June 2026. The
  RevenueCat report principally concerns 2025 data. Publication year is not
  silently substituted for observation year.
- Run-rate revenue, ARR, paid seats, infrastructure revenue, subscription
  retention, and active users retain their original meanings. None is treated
  as a universal measure of useful delegation.
- Comparative reliability, Berry demand, willingness to pay, and the forecasts
  are not verified outcomes. They require the proposed observations and trials.
