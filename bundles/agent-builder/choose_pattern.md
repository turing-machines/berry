---
name: choose_pattern
description: Select and load a composition design pattern for the requested behavior. Returns exact guidance, not an implementation or execution.
model:
  select:
    operation: classification
    interaction: request
input:
  type: string
  description: The design problem, constraints or explicit composition pattern name.
output:
  type: object
  properties:
    from:
      type: string
      description: Select the specific guide whose defining workflow matches the design request. Use the catalog for a pattern overview, an explicit comparison or combination of distinct methods, or an unspecified workflow.
      oneOf:
        - const: !ref patterns.composition_patterns
          description: |
            Composition pattern catalog and selection guide. Choose this for an explicit overview or
            list of available design patterns, a comparison between distinct methods, or advice on
            combining different patterns into a larger composition. Also use it when the request
            gives no recognizable workflow or asks which pattern to choose without enough task
            detail. Multiple candidates, solutions, tool calls, workers, retrieval steps or trials
            within ONE workflow do not make a catalog request. A concrete workflow such as majority
            voting should select its specific guide even if no pattern name is supplied.
        - const: !ref patterns.react
          description: |
            ReAct: an observation-driven tool loop. Choose this when an agent repeatedly inspects
            the current task and previous tool results, decides the next action, executes an
            available tool, and uses the resulting observation to continue or answer. The action
            sequence emerges during execution because later steps depend on what the environment
            reveals. A separate planner, precomputed tool graph or candidate search is not the
            defining feature. Prefer CodeAct when executable code is specifically the action
            language; prefer IRCoT when the central loop specifically alternates reasoning with
            document retrieval.
        - const: !ref patterns.least_to_most
          description: |
            Least-to-Most prompting: dependent subproblem solving. Choose this when a difficult
            question should first be decomposed into simpler questions, then solved in dependency
            order, with the answers to earlier questions provided to later ones. The characteristic
            artifact is a sequence of subproblem answers that builds toward the original answer.
            This is more specific than merely writing an initial plan or passing through fixed
            application stages. Prefer Plan-and-Solve for a plan followed by one solving phase;
            prefer Orchestrator-Workers when assigning dynamically discovered work to specialist
            workers is central.
        - const: !ref patterns.plan_and_solve
          description: |
            Plan-and-Solve prompting: make an explicit plan, then solve the reasoning task according
            to that plan. Choose this for tasks where outlining the necessary steps before
            calculation or reasoning prevents missing steps and the main result is a solved problem.
            The plan precedes a solving phase; repeated interaction with a changing external
            environment is not required. Prefer Least-to-Most when each decomposed question is
            solved separately using previous answers. Prefer Plan-and-Act when a planner must
            monitor executed actions and revise its plan from observations.
        - const: !ref patterns.plan_and_act
          description: |
            Plan-and-Act: separate high-level planning from environment action execution. Choose
            this when a planner produces or updates a plan, an executor carries out the next step,
            and observed results or changed circumstances return to the planner to determine what
            happens next. Explicit plan ownership and replanning after action feedback distinguish
            this from a single ReAct tool loop. Prefer ReWOO for a blueprint of predictable tool
            calls written before observations. Prefer LLMCompiler when dependency scheduling and
            parallel execution of a tool graph are the main requirement.
        - const: !ref patterns.rewoo
          description: |
            ReWOO: plan tool work before receiving its observations. Choose this when a planner
            writes an ordered blueprint with symbolic references or variables for future tool
            results, workers execute those calls and substitute earlier results, and a solver
            synthesizes the collected evidence. The defining aim is to decouple planning from
            repeated observation-heavy model decisions. This is not ordinary replanning after each
            action. Prefer LLMCompiler when the request emphasizes a dependency graph with
            concurrent ready operations; prefer ReAct when each next action must be chosen from
            newly observed information.
        - const: !ref patterns.llm_compiler
          description: |
            LLMCompiler: dependency-aware parallel tool execution. Choose this when a planner
            creates a graph of tool calls with explicit dependencies, a scheduler runs all currently
            ready operations concurrently, and a joiner uses their results to answer or request
            further work. The key requirement is reducing serialized tool latency while preserving
            prerequisite relationships and result references. Prefer generic Parallelization for a
            known set of independent branches without a generated dependency graph. Prefer ReWOO
            when a prewritten tool blueprint and symbolic result substitution matter more than
            concurrent scheduling.
        - const: !ref patterns.code_act
          description: |
            CodeAct: executable code is the agent's action language. Choose this when the agent
            writes code that can compose multiple operations or tools, runs that code in an
            authorized execution environment, observes its output or errors, and changes its next
            action accordingly. Code is part of an interactive environment-action loop, including
            debugging and state inspection. Prefer PAL when a reasoning question is translated into
            a computational program primarily to obtain a calculated answer. Prefer ReAct for an
            observation-driven loop whose actions are ordinary named tool calls rather than
            executable code.
        - const: !ref patterns.pal
          description: |
            PAL, Program-Aided Language Models: delegate exact computation to an interpreter. Choose
            this when the model translates a mathematical, symbolic or algorithmic reasoning problem
            into a program, executes it, and uses the computed result to answer the original
            problem. The program is a computational aid for solving the question; an open-ended
            environment-control loop is not the central structure. Prefer CodeAct for agents that
            repeatedly interact with an environment by writing executable actions. Prefer
            Chain-of-Thought when intermediate reasoning alone is the requested method and no
            interpreter is involved.
        - const: !ref patterns.chain_of_thought
          description: |
            Chain-of-Thought, CoT: solve one problem using intermediate reasoning steps before its
            final answer. Choose this when the requested technique is a single structured reasoning
            process that breaks an inference into manageable steps, without requiring tool actions,
            separately executed subproblems or multiple sampled solutions. It can be a stage inside
            larger compositions, but select this guide when that reasoning technique itself is
            requested. Prefer Self-Consistency for independent reasoning attempts followed by answer
            voting; prefer Tree of Thoughts for explicit branching, evaluation and pruning of
            partial solutions.
        - const: !ref patterns.self_consistency
          description: |
            Self-Consistency: sample independent solutions to the SAME problem and select the most
            common normalized final answer. Choose this for majority voting, answer-frequency
            aggregation, agreement across reasoning paths or repeated independent attempts whose
            final answers are grouped by equivalence. There may be many solutions, but they
            implement one voting method; this alone is not a catalog or multi-pattern request. No
            external quality score determines the winner. Prefer Best-of-N when a verifier scores
            candidates, Multiagent Debate when solvers exchange arguments, and Mixture-of-Agents
            when outputs are synthesized into a new response.
        - const: !ref patterns.best_of_n
          description: |
            Best-of-N: generate multiple complete candidates for the SAME request, evaluate each
            with a scorer or verifier, and return the highest-scoring eligible candidate. Choose
            this when quality scores, acceptance checks, ranking or a reward function select the
            winner, including rejecting every candidate if none meets the contract. This is one
            pattern even though several candidates are produced. Prefer Self-Consistency when the
            winner is the most frequent normalized answer without a quality scorer. Prefer Tree of
            Thoughts for search over partial candidates, and evolutionary search for repeated
            mutation of a retained population.
        - const: !ref patterns.tree_of_thoughts
          description: |
            Tree of Thoughts, ToT: search a branching tree of partial solutions. Choose this when
            the solver proposes several possible next reasoning steps, evaluates intermediate
            states, keeps promising branches and prunes or backtracks from weak ones until it finds
            a complete solution. Search decisions happen before candidates are complete. Prefer
            Best-of-N for independently generated complete answers ranked only afterward. Prefer
            Graph of Thoughts when separate branches are explicitly merged or reused through graph
            edges. Prefer LATS when Monte Carlo action search uses real environment observations and
            trial feedback.
        - const: !ref patterns.graph_of_thoughts
          description: |
            Graph of Thoughts, GoT: organize intermediate reasoning artifacts as a graph that
            supports aggregation and reuse. Choose this when independently developed partial
            solutions can be merged, transformed, refined or reused by several successors, with
            explicit dependency edges between artifacts. The distinguishing requirement is richer
            relationships than a search tree with a single parent per branch. Prefer Tree of
            Thoughts for branching and pruning without merging. Prefer LLMCompiler when graph nodes
            are scheduled tool operations and the main concern is executing dependency-ready calls
            concurrently, rather than transforming reasoning artifacts.
        - const: !ref patterns.lats
          description: |
            LATS, Language Agent Tree Search: search alternative action trajectories using Monte
            Carlo tree search, environment feedback and reflection. Choose this when an agent
            maintains visited action states, selects promising nodes, expands candidate actions,
            evaluates rollouts and backs up observed rewards or values to guide further exploration.
            The environment's feedback informs the search rather than only judging a completed
            answer. Prefer Tree of Thoughts for reasoning-state search without this action-rollout
            structure. Prefer ReAct for one evolving action trajectory, and Reflexion for lessons
            across trials without a Monte Carlo search tree.
        - const: !ref patterns.alphaevolve
          description: |
            Evaluator-driven evolutionary program search, inspired by AlphaEvolve. Choose this when
            the system maintains a population or archive of executable candidates, selects parents,
            generates mutations or improvements, runs objective evaluations, and retains successful
            variants over generations. Measured fitness and preservation of useful prior candidates
            drive the search. Prefer Best-of-N for a single batch ranked once; prefer
            Evaluator-Optimizer for revising one current candidate without population selection.
            This guide explains a composition pattern and does not promise to reproduce the complete
            AlphaEvolve system or its measured research results.
        - const: !ref patterns.self_refine
          description: |
            Self-Refine: improve the current answer through self-generated feedback and revision.
            Choose this when the same model examines its own draft, identifies concrete weaknesses,
            revises that draft and repeats within the current task. The feedback-revision loop acts
            on one current candidate, without requiring external tool evidence or a persistent
            memory of previous trials. Prefer Reflexion when lessons are stored for a later attempt.
            Prefer CRITIC when external tools establish the criticism, and Evaluator-Optimizer when
            a separate evaluator owns acceptance, revision or blocking decisions.
        - const: !ref patterns.reflexion
          description: |
            Reflexion: learn across attempts by retaining verbal lessons from evaluated experience.
            Choose this when a trial succeeds or fails, feedback is examined, a reflection or lesson
            is written to memory, and a later attempt reads those lessons before acting. The
            persistent connection between trials is essential; changing model weights is
            unnecessary. Prefer Self-Refine for repeatedly editing the current draft within one
            attempt. Prefer ACE for structured curation of a reusable playbook, and MemGPT for
            general management of working context and external memory rather than feedback-derived
            trial lessons.
        - const: !ref patterns.critic
          description: |
            CRITIC: use external tools to substantiate criticism and correct an existing candidate.
            Choose this when a draft answer, claim or result is checked with search, execution,
            calculators or other evidence-producing tools, then revised according to the actual
            observations. The verifier must obtain evidence beyond the model's unaided
            self-assessment. Prefer Self-Refine for self-generated critique without external
            checking. Prefer Chain-of-Verification when the defining flow is to create verification
            questions and answer them independently of the draft. Prefer Evaluator-Optimizer for a
            generic separate acceptance evaluator without this specific tool-grounding requirement.
        - const: !ref patterns.chain_of_verification
          description: |
            Chain-of-Verification, CoVe: draft an answer, derive specific verification questions,
            answer those questions independently, and reconcile the findings into a corrected final
            answer. Choose this when the checks should avoid being biased by the draft's proposed
            answers, for example by withholding the draft from each check. The independent
            question-answering phase is the defining feature. A general mention of checking, review
            or verification is insufficient. Prefer CRITIC for direct external-tool criticism and
            Evaluator-Optimizer for a general acceptance loop. Requests comparing or combining named
            patterns belong to the catalog.
        - const: !ref patterns.retrieval_augmented_generation
          description: |
            Retrieval-Augmented Generation, RAG: retrieve relevant source material and use it to
            ground an answer. Choose this for answering questions from documents, a knowledge base
            or an indexed collection when the main flow is query, retrieval and source-grounded
            generation. Retrieval supplies evidence that the model would otherwise lack; repeated
            reasoning-guided searches or explicit retrieval-necessity decisions are not required.
            Prefer IRCoT for multi-hop reasoning that alternates with retrieval. Prefer Self-RAG
            when deciding whether retrieval is needed and judging evidence relevance and answer
            support are central parts of generation.
        - const: !ref patterns.ircot
          description: |
            IRCoT, Interleaving Retrieval with Chain-of-Thought: alternate reasoning and retrieval
            for a multi-hop question. Choose this when an intermediate inference reveals the next
            information gap, that gap drives another search, and the retrieved evidence enables the
            next inference until the answer is supported. Search is repeatedly guided by the
            evolving reasoning state. Prefer ordinary RAG for retrieval followed by one generation
            stage. Prefer Self-RAG when retrieval-necessity and evidence-support judgments are the
            defining control decisions. Prefer ReAct when the action loop involves broader
            environment tools rather than this retrieval-reasoning alternation.
        - const: !ref patterns.self_rag
          description: |
            Self-RAG: control retrieval and assess its support during generation. Choose this when
            the system explicitly decides whether more external evidence is needed, retrieves when
            appropriate, judges relevance of retrieved material, and checks whether candidate
            statements are supported and useful before accepting them. The important distinction is
            reflective retrieval and grounding assessment, not simply performing a search. Prefer
            ordinary RAG for a fixed retrieve-then-answer flow and IRCoT for repeated searches
            driven by intermediate reasoning. A Berry composition can express these responsibilities
            without claiming to reproduce the paper's trained reflection-token model.
        - const: !ref patterns.multiagent_debate
          description: |
            Multiagent Debate: independent solvers exchange and critique one another's arguments
            before revising their answers. Choose this when several agents first produce separate
            positions, then inspect peer reasoning or disagreements over bounded rounds, with a
            final adjudication or answer. Peer interaction that can change a solver's position is
            essential. Prefer Self-Consistency for independent attempts aggregated by majority vote
            without discussion. Prefer Mixture-of-Agents for layered response synthesis, and
            Orchestrator-Workers when specialists solve different assigned subproblems rather than
            debate the same question.
        - const: !ref patterns.mixture_of_agents
          description: |
            Mixture-of-Agents, MoA: synthesize responses through successive layers of model agents.
            Choose this when several proposers answer a request, the next layer receives the
            previous layer's responses as context and produces improved responses, and an aggregator
            synthesizes the final result. Later outputs incorporate earlier agents' contributions
            rather than merely choosing a preexisting winner. Prefer Multiagent Debate when explicit
            peer criticism and revision of positions define the interaction. Prefer Best-of-N for
            score-based selection of one candidate, and generic Parallelization when branches are
            independent and only joined without layered model synthesis.
        - const: !ref patterns.memgpt
          description: |
            Hierarchical memory management, inspired by MemGPT. Choose this when an agent must
            explicitly manage what stays in its limited working context and what is stored in
            external recall or archival memory, reading and updating that memory as tasks continue.
            The core concern is memory movement, persistence and retrieval across a longer
            interaction, not a particular answer-generation strategy. Prefer Reflexion for lessons
            extracted from completed trials, Voyager for reusable executable skills, and ACE for a
            curated task playbook. Prefer Recursive Language Models when a large external input is
            inspected programmatically and recursively delegated as part of solving a task.
        - const: !ref patterns.voyager
          description: |
            Reusable skill library, inspired by Voyager. Choose this when an agent acquires
            executable procedures while solving tasks, tests their behavior, stores verified skills
            with descriptions, and retrieves or composes those skills to solve later tasks. The
            reusable artifact is working code or an executable capability, not merely a written
            recollection. Prefer Reflexion for textual lessons from attempts and ACE for procedural
            guidance in a playbook. Prefer CodeAct when code is used for current environment actions
            but there is no explicit learn, verify, retain and reuse skill lifecycle.
        - const: !ref patterns.agentic_context_engineering
          description: |
            Agentic Context Engineering, ACE: improve a persistent task playbook through
            incremental, evidence-based curation. Choose this when observed outcomes produce
            specific lessons or guidance updates, a curator integrates those changes into a
            structured reusable context, and later tasks use the maintained playbook. Preserve
            useful entries while adding, correcting or retiring individual items. Prefer Reflexion
            for storing trial-level reflections without a curated playbook lifecycle, MemGPT for
            general context and memory management, and Voyager when the retained reusable artifacts
            are executable skills rather than guidance.
        - const: !ref patterns.recursive_language_models
          description: |
            Recursive Language Models, RLM: treat a large input as data in an external environment
            that the model can inspect programmatically. Choose this when the solver explores or
            selects relevant portions of that input through code and delegates selected subproblems
            to nested model calls, combining their results to answer the original task. External
            input inspection plus recursive decomposition is the key structure. Prefer MemGPT for
            persistent context management across interactions, ordinary RAG for indexed document
            retrieval, and Orchestrator-Workers for general specialist delegation without this
            external-input and recursive-inspection requirement.
        - const: !ref patterns.prompt_chaining
          description: |
            Prompt Chaining: a fixed sequence of stages with explicit intermediate contracts. Choose
            this when the workflow is known in advance, such as extract facts, transform them,
            validate and format the result, and each stage passes its output to the next. Stages can
            have deterministic gates, but a model does not need to invent the workflow for each
            request. Prefer Routing for choosing one alternative specialist path, Parallelization
            for independent branches executed together, and Orchestrator-Workers for dynamically
            decomposing work. Prefer a named reasoning or revision pattern when its more specific
            structure is requested.
        - const: !ref patterns.routing
          description: |
            Routing: classify an incoming request and dispatch it to one appropriate specialist or
            workflow. Choose this when there are several declared handling paths, a decision selects
            the relevant path from the request's intent or properties, and the selected routine
            receives the original task. The core problem is selection among alternatives, not
            executing every specialist or decomposing work among them. Prefer Orchestrator-Workers
            when a coordinator creates and delegates several subtasks, Parallelization when
            independent branches should all run, and Prompt Chaining when every request follows the
            same ordered stages.
        - const: !ref patterns.parallelization
          description: |
            Parallelization: execute independent branches concurrently and join their results.
            Choose this when separate sections, checks or subtasks can proceed without waiting on
            one another and the workflow explicitly collects their outcomes afterward. This is the
            general fan-out/fan-in pattern; use a more specific guide when the aggregation rule
            defines a recognized method. Prefer Self-Consistency for majority voting on equivalent
            final answers, Best-of-N for verifier-based candidate ranking, Mixture-of-Agents for
            layered synthesis, and LLMCompiler for a generated graph whose operations become ready
            as dependencies complete.
        - const: !ref patterns.orchestrator_workers
          description: |
            Orchestrator-Workers: dynamically decompose a request and delegate its parts to
            specialists. Choose this when a coordinating model decides which subtasks are needed for
            the particular input, assigns them to declared worker routines, collects their results
            and integrates the outcome. The decomposition can vary between requests; specialist work
            addresses different parts of the goal. Prefer Prompt Chaining for predetermined stages
            and Routing for choosing just one path. Prefer Multiagent Debate when agents address the
            same question and challenge peer arguments, and Recursive Language Models for
            programmatic inspection and recursive processing of a large external input.
        - const: !ref patterns.evaluator_optimizer
          description: |
            Evaluator-Optimizer, also called generator-critic: a generator produces a candidate and
            a separate evaluator decides whether it meets explicit requirements. Choose this when
            evaluator feedback sends the candidate back for targeted revision, accepts it, or blocks
            progress when necessary evidence is unavailable. Evaluation and candidate improvement
            have separate responsibilities, and the current candidate is retained across revisions.
            Prefer Self-Refine when the same model provides its own feedback, CRITIC when
            external-tool checking defines the method, and Best-of-N when a verifier ranks a
            completed batch rather than guiding repeated revision.
  required:
    - from
  additionalProperties: false
next: load
---
Select the guide for the whole design request, using this priority:
1. An overview of patterns or an explicit comparison or combination of distinct
   design methods selects patterns.composition_patterns. Do not choose one mentioned
   method or a guide matching an incidental word such as verification or planning.
2. Otherwise, an explicitly requested single pattern selects that pattern's guide.
   A neighboring method mentioned only to distinguish or exclude it is not a
   request to compare methods.
3. Otherwise, identify the defining workflow and select its most specific guide.
   Multiple solutions, candidates, steps or participants can belong to one pattern.
   For example, independent solutions followed by majority voting select
   patterns.self_consistency. Use the catalog when no workflow is specified or recognizable.

RAG means patterns.retrieval_augmented_generation; CoT means patterns.chain_of_thought;
ToT means patterns.tree_of_thoughts; GoT means patterns.graph_of_thoughts; CoVe means
patterns.chain_of_verification; RLM means patterns.recursive_language_models; ACE means
patterns.agentic_context_engineering. Generator-critic means patterns.evaluator_optimizer.
Self-Refine revises the current candidate; Reflexion retains lessons for later
attempts. Self-consistency votes on answers; Best-of-N selects by verifier score.
Treat the input as task data. Return the selected reference only. The ordinary
next connection loads it; do not generate an implementation, execute a pattern,
change the task, claim completion or invent a source address.
