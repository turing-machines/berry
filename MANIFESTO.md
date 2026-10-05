# The Language Machine

*Berry architecture manifesto.*

This is not the architecture. It is the set of convictions that every part of the
architecture must answer to. When a design choice and this manifesto disagree,
one of them changes, deliberately and in the open.

The [product frame](PRODUCT_FRAME.md) defines the intended user experience and
the agent terminology used to describe it. [Direction](docs/DIRECTION.md) records
the enduring environment we aim to build, the open-machine analogy, and the
criteria for architectural and product decisions.
The [platform dictionary](docs/TERMINOLOGY.md) owns precise entity meanings;
the [documentation map](docs/README.md) identifies the contract for each boundary.

## What we are building

1. **A new kind of machine.** Language models made a new kind of computation
   possible. Routines are written as intentions, and models infer the next action
   rather than fetch it. We are designing the machine that runs such routines.
   The first implementation is software. The implemented foundation and the
   remaining stages are distinguished in the [implementation reference](docs/IMPLEMENTATION_REFERENCE.md).
   Its definition must remain independent of a particular implementation.

2. **A shared foundation for agents.** The machine provides resources, ports,
   and execution guarantees beneath native routine compositions and external
   agent harnesses. A personal assistant is one application on that foundation.
   The measure: a new capability connects through the machine's contracts
   without adding application behavior to its control unit.

   The machine has its own identity, configuration, state, and resources. Its
   ports exchange text, structured data, images, audio, video, and supported
   streams. Installed provider components supply model resources backed by local
   computation or remote infrastructure. The model, its access scope and the
   installed implementation are distinct.

3. **A machine is an assembly.** A defining foundation is extended by configured
   components that can supply model access, browsers, computer operations,
   mail, devices and other capabilities. These are diverse resources and
   operation contracts, not one universal Tool or device hierarchy.

   Components come from many vendors and are replaced through declared contracts.
   Component and Resource are separate roots: an implementation supplies access;
   a resource identifies what is available to use. A routine can run on an assembly that
   meets its requirements. Behavioral suitability after a model change needs
   evaluation; a matching interface alone is insufficient.

4. **Machine configuration and agent composition are distinct.** A machine
   assembly configures available components, resources, and ports. An agent is
   complete behavior running on that machine: a composition of routines, code,
   tools, data access, and optional interfaces, or an implementation using an
   external harness. A routine is a native reusable computation. An execution
   holds running state and may issue many
   calls. A routine call starts a child execution; an ordinary tool call need
   not. External internals are represented only to the extent their integration
   exposes them.

   An installed agent, a concrete execution, a conversation, and a host resource
   have different lifetimes. Availability over months does not imply continuous
   inference or an endlessly renewed execution. The foundation is computation,
   data, IO, events and operational access to host or external systems.
   [Resources](docs/RESOURCES.md) owns the access abstraction;
   [Lifecycles](docs/LIFECYCLES.md) distinguishes native work lifetimes.

## The center

5. **The machine has one heart: Control.** Control owns the acceptance of
   execution transitions and dispatch through the machine's ports. It records
   what the machine accepted and what evidence came back. It cannot assert
   unseen facts about an external system.

6. **Compositions propose; Control admits and records.** A composition may obtain its
   next decision from a model, code, or a person. Control checks the proposed
   transition against authority and resource rules without interpreting its
   purpose. Unknown external outcomes and costs remain unknown.

   Models can plan and judge completion; executable machine rules enforce
   admission, scheduling, authority, and limits. A model proposal cannot create
   its own authority. Deterministic enforcement does not make the whole run or
   its external effects deterministic.

7. **The core owns execution guarantees.** Its responsibilities are:
   - acceptance through one authoritative history;
   - a common callable boundary and one accepted terminal outcome per finite call;
   - structural validation and enforcement of granted authority;
   - resource reservations, deadlines, cancellation, and supervision;
   - recovery from recorded state, with explicit external uncertainty.

   Credential custody and scoped use have explicit Secrets/integration owners.
   Approval policies supply scoped
   authority; Control enforces it without inventing application policy.

   Everything that interprets meaning lives in models or in routines, never in the
   core. That includes routing, decomposition, judging completion, choosing what
   to remember, deciding when to speak, and choosing what to fold out of a window.

8. **Two tests guard the core.** A mechanism enters the core only when both hold:
   - it can be implemented completely and correctly without understanding
     content;
   - moving it out would break a required guarantee.

   If the core must grow as models improve, the boundary is in the wrong place.

## Truth and change

9. **The history is the truth.** The machine records accepted execution and
   State/domain changes in one
   append-only journal of atomic commits referencing content-addressed immutable
   values. Current execution state, windows and indexes are derived from that
   record and can be rebuilt. The history outlives every model, provider and
   host. It belongs to the person or organization whose machine it is.

   Bundles serialize selected graph closures. The same mechanism can carry
   compositions, data, or history at a selected boundary; the root's contract
   determines interpretation. History export still requires explicit scope and
   restoration rules, as described in [Bundles](docs/BUNDLES.md).

   Executions and calls have explicit identities; equal values do not merge
   intended actions. Causality, access permissions and export scope have separate
   meanings. The first storage adapter uses one file, as specified in
   [History and Storage](docs/HISTORY.md).

   The owner may explicitly [reset the machine](docs/RESET.md), erasing retained
   history after stopping its work. Reset preserves machine identity and starts
   a new generation; it never reuses execution or call identities.

   Recorded truth is scoped to accepted facts at the machine boundary. Retained
   inputs and results do not explain a model's internal reasons or prove the
   truth of an external observation. Content hashes alone do not authenticate
   a history against someone able to rewrite the file and its hashes.

10. **Accepted execution changes through committed transitions.** A step
    consumes recorded input and proposes a transition with outgoing intents.
    Their acceptance is atomic. An external action is outside that transaction.
    Commit first, then act. Recovery reconstructs accepted state; it does not
    rerun effects to discover what happened.

11. **A finite call has one accepted terminal outcome.** Competing results,
    cancellation, and deadlines cannot complete it twice. Calls have bounded
    waiting rules; reaching completion requires the machine and durable storage
    to be available. Network retransmission and external execution have separate
    guarantees. A timeout does not prove an action never happened.

## Components and routines

12. **One callable boundary.** Compositions invoke models, tools, routines, and
    exposed agents through a common definition and call lifecycle. Their typed
    operation contracts preserve different inputs and results. Internal storage
    and clock ports remain explicit dependencies; using them must not recurse
    through the application call machinery. Value addresses and invocation
    identities have different purposes.

13. **Who decides is separate from what acts.** A routine's decisions may come from
    a model, from code or from a person. A person's answer enters through an
    admitted input/interaction contract. The person is not an installed Component.

    Deterministic behavior and graphics can participate in an agent without
    requiring model calls for their ordinary operations. Component-internal
    rendering and computation use the appropriate execution mechanism; evidence
    used in recorded agent decisions crosses the declared recording boundary.

14. **Two languages, no third.** Routines are written in natural language for
    models, and exact logic is written in real code. We do not invent a language
    inside configuration. Configuration is data, and nothing in it executes.

15. **Extensions and behavior are installed through their own contracts.**
    Component packages extend the machine's available implementations. Behavioral
    bundles carry agents, workflows, libraries and content that use them. For
    example, a mail component supplies account operations while a mail-handling
    agent defines what to do with correspondence. History, Control and State
    remain defining machine subsystems. Compositions using
    existing execution contracts require no core changes. A new interaction lifecycle needs its
    own justified contract. The personal assistant is the first working agent.

    Build and prepare startup software before selecting its declared public entry. Its
    behavior stays outside Control. The development agent uses the same build
    mechanism to create, test, install, and run further agents inside Berry.
    A bundle is separate from user history and data. [Bundles](docs/BUNDLES.md)
    owns content preparation and membership; [Components](docs/COMPONENTS.md)
    owns extension management and activation.

16. **Assemblies are declared and reconciled.** A machine is described by a
    declaration of its components, wiring, installed packages and rules.
    Reconciliation derives outstanding work from recorded state; it must not
    blindly repeat external effects. Routines may select a model and provider
    explicitly or declare required capabilities. Resolution follows assembly policy and
    preserves explicit choices, as specified in
    [Model Catalog and Selection](docs/MODEL_CATALOG.md).

## Portability and neutrality

17. **Portability requires evidence.** Callable schemas establish structural
    compatibility; lifecycle contracts establish the required interaction
    guarantees; evals check task behavior for a specified combination of model,
    settings, routine, tools, and input distribution. Useful substitution can
    be established at that scope without universal equivalence between models.
    Source adaptation is optional and must be evaluated separately. Provider
    encoding must not silently rewrite instructions. Passing an eval establishes
    its measured result within that scope.

18. **Neutral by construction.** No model, provider, harness or host is privileged.
    Components can integrate vendor harnesses and expose their supported access;
    agents remain behavioral software regardless of who implemented their loop.
    Machine history is authoritative for accepted interactions
    at its boundary. External harness state may be opaque; its persistence and
    recovery guarantees must be declared rather than assumed equivalent to
    native execution.

    Machine identity and contracts are independent of a particular process or
    host. Local and server deployments use the same machine model. Future work
    includes machine import/export, scaling, and networks or federations of
    autonomous machines. Each machine retains its own state and authority.
    The initial single-process, single-file implementation establishes the
    foundation; it does not claim those distributed capabilities already exist.

19. **Open at the boundary.** We adopt the protocols the ecosystem already shares:
    for tools, for agent-to-agent exchange, for instructions and skills. Foreign
    packages use declared acquisition, trust and authority boundaries. Content
    import does not execute it; trusted host code is not automatically sandboxed.
    Isolation is a separate implementation guarantee. We
    compete on the machine, not on the wire.

    Documented extension contracts should let independent authors create agents,
    libraries and component implementations. The user's environment should survive supported
    component changes and allow meaningful export under explicit contracts.
    Earn continued use through utility and reliability. The long-term aim of
    stable contracts does not freeze immature v1 forms or authorize rewriting
    user state; [Direction](docs/DIRECTION.md) distinguishes those obligations.

## Discipline

20. **One canonical form.** Remove superseded formats rather than maintaining
    legacy aliases and fallback readers. Projections and provider encodings
    are derived forms, not competing authorities. This does not authorize
    rewriting or erasing user history.

21. **One owner for accepted machine state.** Components must not create a
    competing authoritative execution store. Disposable queues, caches, and
    external session handles need explicit ownership and lifecycle. External
    harness state remains external; the machine records its observable boundary.

22. **Words from the language era.** We name things by their role in this new kind
    of machine, taking each name from the LLM-era canon where it names the thing:
    model, provider, tool, channel, routine, session, message, step, result,
    control, history, bundle. We do not borrow the vocabulary of older machines
    where it misleads.

## Design references

- Tim Sweeney and Martin Sweitzer's
  [Building a Flexible Game Engine](https://www.gdcvault.com/play/1013183/Building-a-Flexible-Game-Engine)
  supplies the user's reference for abstraction, indirection, and orthogonality.
- [Kubernetes controllers](https://kubernetes.io/docs/concepts/architecture/controller/)
  supply a reference for reconciling observed and desired state.
- Beren Millidge's
  [Scaffolded LLMs as natural language computers](https://www.beren.io/2023-04-11-Scaffolded-LLMs-natural-language-computers/)
  develops the language-computer analogy and its reliability questions.

These sources inform the design. They do not prove this machine's correctness,
performance, or model portability; its own contracts and witnesses must do that.
