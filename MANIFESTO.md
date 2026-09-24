# The Language Machine

*Berry architecture manifesto.*

This is not the architecture. It is the set of convictions that every part of the
architecture must answer to. When a design choice and this manifesto disagree,
one of them changes, deliberately and in the open.

## What we are building

1. **A new kind of machine.** Language models made a new kind of computation
   possible. Routines are written as intentions, and models infer the next action
   rather than fetch it. We build the machine that runs such routines. For now it
   is implemented in software, but its definition does not depend on any
   implementation.

2. **Not a harness, not a product.** A harness is a loop around one model. A
   product is one thing built for one audience. We build the machine that
   assemblies are built on, the way a game engine stands under its games. The
   measure: a new capability arrives as a component or a routine, never as a
   change to the machine.

3. **A machine is an assembly.** A machine is assembled from components:
   - models of every class;
   - tools that act on the world;
   - channels that connect it to people and to the outside: chat, voice, mail,
     camera, notifications.

   A model is one kind of component. Components come from many vendors and are
   replaced the way parts of an assembly are replaced. There will be countless
   assemblies, and routines must run on all of them.

4. **Every assembly is a machine.** An assembly is one named machine: what a
   person talks to. The language machine is what every assembly is made of.
   Sub-agents are child sessions: the tree of computations an assembly grows as
   routines call routines. They are not primitives of the machine.

## The center

5. **The machine has one heart: the runner.** Every architecture grows around
   one root idea, as a city grows around its center. Ours is the runner at the
   core. Every input, call, reply and effect passes through it, and it is the only
   place that decides what has become real.

6. **Models propose; the core decides what becomes real.** There are two centers,
   and they must not be confused.
   - The center of decisions is the model. What to do next is inferred, not coded.
   - The center of truth and authority is the core. It knows what happened, what
     is allowed, what it cost and how to recover.

   Intelligence lives at the edges and improves with every generation. Guarantees
   live at the center and must hold however capable the edges become.

7. **The core holds guarantees, never intelligence.** It holds exactly six things:
   1. one history of truth;
   2. one way to call anything, with exactly one reply per request;
   3. admission that belongs to it alone: schemas, permissions, secrets;
   4. budgets, deadlines and cancellation;
   5. supervision, and recovery from the history;
   6. a deterministic envelope around destructive calls.

   Everything that interprets meaning lives in models or in routines, never in the
   core. That includes routing, decomposition, judging completion, choosing what
   to remember, deciding when to speak, and choosing what to fold out of a window.

8. **Two tests guard the core.** A mechanism enters the core only when both hold:
   - it can be implemented completely and correctly without understanding
     content;
   - moving it out would break a required guarantee.

   If the core must grow as models improve, the boundary is in the wrong place.

## Truth and change

9. **The history is the truth.** The machine's state is an append-only,
   content-addressed history. Everything else is derived from it and can be
   rebuilt: sessions, views, windows, indexes, portraits. The history outlives
   every model, provider and host. It belongs to the person or organization whose
   machine it is.

10. **The step is the only way anything changes.** A step consumes a message and
    commits a new state and outgoing messages atomically. Each of these is a step:
    - a model's answer being taken in;
    - a handler's result;
    - a channel event;
    - a controller reconciling;
    - an installation;
    - a person's answer.

    Commit first, then act. Recovery replays what was committed; it never guesses
    what happened.

11. **Every request meets exactly one result.** It is completed, failed, timed
    out, cancelled, or honestly unknown. Nothing is silently lost or delivered
    twice, and nothing claims to know what it does not.

## Components and routines

12. **One object model, one way to call.** Everything in the machine is an
    addressed object with a declared shape. Storage, history, inspection,
    synchronization and presentation therefore work for every kind of object,
    including kinds that did not exist when the machine was written. Every
    component, whatever its body, is reached by the same call.

13. **Who decides is separate from what acts.** A routine's decisions may come from
    a model, from code or from a person. A person answering a question is a
    component behind a channel, not a special case.

14. **Two languages, no third.** Routines are written in natural language for
    models, and exact logic is written in real code. We do not invent a language
    inside configuration. Configuration is data, and nothing in it executes.

15. **Capabilities are installed, not built into the machine.** They ship as
    bundles of routines, code, tool definitions and evals: memory, reflection, mail,
    documents, a whole assistant. They are installed into a machine without
    touching its core. The personal assistant is our first distribution, not our
    architecture.

16. **Assemblies are declared and reconciled.** A machine is described by a
    declaration of its components, wiring, installed packages and policies.
    Controllers bring what exists toward what is declared, and repeating that is
    always safe. Routines select components by what they are, never by who made
    them.

## Portability and neutrality

17. **Portability is behavioral, and it is proven.** Interfaces are tool definitions
    with evals. What travels is a routine's source: tool definition, instruction, metric,
    evals. Its adaptation to a particular model is derived from that source and
    accepted only when the evals pass. Swapping a model is an operation with a
    verdict, not a hope.

18. **Neutral by construction.** No model, provider, harness or host is privileged.
    Vendor harnesses and vendor agents are welcome as components behind our
    tool definitions. Vendor-held state is a cache, never the truth.

19. **Open at the boundary.** We adopt the protocols the ecosystem already shares:
    for tools, for agent-to-agent exchange, for instructions and skills. Foreign
    packages are accepted as input, sandboxed and under granted authority. We
    compete on the machine, not on the wire.

## Discipline

20. **One canonical form.** No legacy aliases, no compatibility layers, no parallel
    representations. When a law changes, the old form is removed.

21. **Growth through the nearest ring.** Every new thing attaches to the core
    through the layer nearest to it and never goes around it: no private stores,
    no private queues, no private recovery. A feature that needs its own truth is
    a design error.

22. **Words from the language era.** We name things by their role in this new kind
    of machine, taking each name from the LLM-era canon where it names the thing:
    model, provider, tool, channel, routine, session, message, step, result,
    runner, history, bundle. We do not borrow the vocabulary of older machines
    where it misleads.

## Lineage

These convictions are old truths applied to a new machine:

- **The end-to-end argument** (Saltzer, Reed and Clark, 1984): keep in the core
  only what it can guarantee completely.
- **Minimality** (Liedtke, 1995): only what cannot live outside belongs inside.
- **The log is the truth** (Gray; ARIES; Helland, 2015).
- **Declared state and reconciliation** (Borg, Omega, Kubernetes).
- **One reflected object model** that outlives changing gameplay languages
  (Unreal Engine).
- **Let it crash** and recover under supervision (Armstrong, Erlang).
- **Language models as computers**:
  - with external memory, language models are universal computers (Schuurmans,
    2023);
  - scaffolded language models are natural-language computers (Millidge, 2023).
