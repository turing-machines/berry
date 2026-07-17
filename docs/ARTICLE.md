# The Ratchet Machine

*A computer built around a rented LLM — the machine is the processor, the model its hired act — derived from scratch, adversarially stress-tested, and reduced to a single form.*

---

Inside every LLM agent — from a plain chat window to Claude Code — a machine is already running. It has a working memory, a processor, an episodic memory, ports, and interrupts. But nobody has written it down *as a machine*. The industry builds harnesses by accretion: context management, RAG, tools, summarization — features stacked on features, with no answer to the question of what is foundation and what is derived. We did the opposite: derived the minimal base of this machine from first principles, tried to destroy it with adversarial research, and then built five floors above what survived — each one forced, none of them optional.

## The base: four lines

The derivation method is iterated deletion. Take everything an agent is usually made of and strike out every entity expressible through the rest. The fixed point of that process:

```
M           the messages — the machine's working memory (accumulator profile)
llm         the model: M → token
micro-tick  M ← M · llm(M)
stop        message boundary — the model ends its own utterance
```

None of these derives from the others and none can be removed: without M there is no state, without llm no transformation, without append no time, without stop no division into steps.

One classification matters here and is almost universally gotten wrong. M is the **working memory** — and it is neither of the two things it habitually gets conflated with. It is not *the context*: the context is the whole window the model reads — system prompt, tools, and the message log together, everything a context switch would save — whereas M is the message log alone, one part of that window. And it is not *memory* in the sense that appears two floors up: an addressed store of episodes. (The industry routinely calls the window itself the model's "memory" — that is the category error, in this machine's coordinates.) The working memory is read whole by the model on every tick, with no addressing inside, the implicit operand and destination of every operation the machine has — the profile classical architecture would call an **accumulator**, with one departure from that kind: a classical accumulator is overwritten by each result; this one appends, so the working memory is simultaneously the machine's full trace.

Everything familiar turns out to be derived. "Input" and "output" are not operations or places — they are a distinction *in time* (before a burst / after a burst), three readings of one log marked by stop moments. The six "obvious" processor operations — store, load, in, out, halt, wait — collapse down the classical reduction ladder (memory-mapped I/O, then the one-instruction move machine) to a single act: append a token.

## The axiom: a ratchet

The base has one axiom, and it named the machine. A ratchet is the pawl-and-gear mechanism that turns in one direction only: reverse motion is not forbidden — it *does not exist in the construction*. Likewise here: the past of M is immutable not by convention but because the machine has no operation that moves backward. Every micro-tick is a click; a token, once appended, sits locked under the pawl. The name keeps good scientific company — Muller's ratchet in evolution, Feynman's Brownian ratchet in physics: devices that turn irreversible clicks into directed motion, which is exactly what the append loop does with tokens.

## The stress test: how the pretty framing died

The first draft claimed something elegant: this machine is a point-by-point *inversion* of the Turing machine — head huge instead of tiny, tape finite instead of infinite, read whole instead of one cell. We handed that claim to an automated adversarial investigation: over a hundred research agents, two dozen primary sources, every claim subjected to three independent adversarial votes.

The inversion died. A deterministic bounded-context language model is formally a finite automaton — the same kind of object as Turing's control, only enormous; one forward pass sits in uniform TC⁰. Stochasticity turned out to be an incidental decoding setting: every universality construction in the literature runs at temperature zero. And — the decisive blow — computational power provably lives *outside the model*: a transformer answering immediately cannot solve even graph connectivity. The power is bought token by token, in the loop: zero appended tokens is TC⁰, a linear budget is capped at context-sensitive languages unconditionally, a polynomial budget lands in the neighborhood of P, and universality is reached only under scaling assumptions, borrowed from the weights — the classical notion of *weak universality*. The machine's only growable resource is time, the number of appended tokens, and no classical architecture makes that power dial so explicit.

What survived is more honest and more interesting than the symmetry that died:

|              | Turing / von Neumann | ratchet machine |
|--------------|----------------------|-----------------|
| head         | finite control, tiny | finite control, enormous, learned |
| tape         | infinite, rewritable | finite, append-only |
| read         | one cell under the head | the whole context, while it fits the window |
| write        | any cell             | append at the end only |
| power lives  | in the head × tape interplay | in the append loop — its budget IS the power |
| lineage      | Turing 1936          | Lag/tag/Post rewriting family, the model as preloaded advice |

Not an inversion — a restriction plus vast fixed advice, with a classical pedigree: the append loop is a Lag system (Wang, 1963), a rewriting model known to be universal for sixty years. The concept survived its own attempted destruction, and that is worth more than the elegance it lost.

## The orbit is written in M

The most unexpected property appears in the language of dynamical systems. The machine is a discrete-time system: state — the context; evolution — the micro-tick; deterministic at temperature zero, a sample path otherwise. In an ordinary machine, state, trace, and trajectory are three different objects: the state forgets its history, the trace is an external record, the trajectory is an abstract curve in phase space. The ratchet forces them to coincide: every state contains all its predecessors as prefixes. **The machine materializes its own orbit** — the trajectory is not observed from outside; it *is* M.

Everything above the base follows from this, because the base carries exactly two built-in tensions and no resolution. CAPACITY: **M is finite, and no operation clears it** — M fills monotonically; each floor above is a forced response to the tension the previous one left behind. POROSITY: **M is one tape, and the model reads all of it without distinction of type** — the world's text is indistinguishable from a command, and the program reads its own input; the disciplines woven through the floors — one author of M, polled delivery, a summary with zero illocutionary force — are that tension's resolution, forced the same way the floors are.

## Floor 1: compaction — the first evictor that can read

When the context nears its limit, the machine cannot erase — but it can *complete*. A cut divides the context at the last closed boundary — never inside an open exchange, so unanswered input is never compacted away. The model reads the departing prefix under an ephemeral projection instruction ("write working notes on the conversation so far — past tense, description only") — the instruction lives in the request, never in M — and its summary lands once, at the *top* of a fresh context, with the recent exchange copied below it verbatim. The prefix is untouched, so a memory episode is the stretch exactly as lived; the log's own order chains the episodes — no overlap needed. The move the base already makes is repeated one level up: stop divides M into messages; compaction divides the trajectory into episodes. *message : episode = episode : trajectory.*

The seam has two ranges because prose and machine record are not equal witnesses. Recent actions cross bit-for-bit, keeping their machine form — a completed call and its result — whose done-ness the model trusts as it never trusts a sentence claiming the same thing. Only the far past crosses as judgment. And the summary carries zero illocutionary force *by mechanics*: it sits above the live conversation, nothing ever answers it, and no burst is granted at the seam — after a compaction the next burst happens for the same reason any burst happens, because unanswered input waits in the verbatim tail. (The alternative — compaction staged as a death: a testament landing as the LAST message, a successor granted an unprompted burst to "continue" it, a projection asking for "the immediate next step" — hands a summary the force of an order by position, granted turn and wording alone: testaments get answered in the third person, completed actions get repeated off their own summary. Dramaturgy is the bug.)

In dynamical terms, compaction is a dissipation event: the projection irreversibly contracts the compacted prefix onto one seed. Whatever the seed omits survives only in memory — generations under irreversible loss, Muller's ratchet working literally.

The arrangement resembles virtual memory with a swap file, and the remaining difference is the interesting part. Like the OS, the machine compacts in the background: past the low watermark a snapshot is taken — one pointer, because an append-only context cannot mutate its past, so writeback needs no copy-on-write — and the projection runs while the agent keeps working; the blocking wait exists only as direct reclaim at the window itself, kept rare by the gap between the watermarks. Swap never blocks the application; compaction never blocks the conversation. What classical paging cannot do is *read*: it evicts bit-exactly, ranked by age and access bits, because it is blind to content. Here the evictor is the model itself — the seed is a semantic digest written by the same model that will later consume it, the first eviction mechanism in computing that can read what it evicts. The loss itself is forced by arithmetic — pigeonhole — but *where* the loss falls is the model's judgment: the window range drops by position, the projection range by judged irrelevance. The new capability carries a new price: fidelity is a behavior, not a guarantee — a model can write the secret into the seed in the same paragraph as the rule "never write the secret into the seed."

## Floor 2: memory — the trajectory made durable

Compaction leaves its own tension: episodes are declared "completed, never erased," yet the continuing context cannot reach them — the seed's summary is all that remains of them there. The resolution uses material that already exists: completed prefixes become episodes. Memory is the trajectory materialized *across* the dissipation events: within an episode the orbit lies in M; compaction is the one point where the state stops carrying its history; the log keeps what the state lost.

Addressing — absent inside M by design — appears here for the first time, and it is two-level, virtual memory taken to its conclusion. The physical address is the generation number, a coordinate in time; it never leaves the memory subsystem, exactly as a process never sees physical frame numbers. The logical address is a point in meaning-space, computed at commit by the machine's **embedder**: a small frozen embedding model that writes nothing into the context and only answers "where does this live in meaning-space." An embedding is a locality-preserving hash — near meanings land near — the exact opposite property of a cryptographic hash, which is why this is associative memory rather than content-addressed storage in the git sense. Translation between the two levels is nearest-neighbour search: meaning to moment.

The address quantum is the message — the machine's word, already cut by stop — so addresses stay sharp: one per utterance, never an average over a whole episode. The transport unit is the episode: a hit on a quantum returns the whole episode. Recall by the phrase, re-read by the episode. And the addresses obey an algebra: **the address of any span of the log is the sum of the addresses of its parts.** In high dimensions a sum stays similar to each of its summands — the bundling operation of hyperdimensional computing — so an episode's coordinate is derived for free from its messages', and the same law extends unchanged to the whole trajectory.

The model's interface to memory is a single typed request: *describe what you are missing.* The model cannot know what lies at generation n — it was not alive then. But it always knows the shape of the hole in its knowledge. **An address in this machine is a description of missing knowledge, not a place on a medium.** A model blinded by compaction phrases the query in its own words, and the meaning-to-moment translation finds the episode with the secret buried at its far end.

Delivery is strictly polled: the model asks by ending its burst with a typed question; the machine answers at the tick boundary. The opposite — the harness injecting memories on its own initiative, RAG-style — would mean a second author of the context, and that is mechanically the same channel prompt injection uses. It is deliberately not built.

## Floor 3: the port — the world

Memory gave the machine a past but no future: after the input message, nothing new could ever arrive. The machine was deaf, and a run ended when its time budget ran out, not when its work did. The port fixes this, and its two directions are asymmetric — the asymmetry is a theorem of the ratchet. Inbound, the world writes on its own clock into the port's buffer, the only surface in the machine the world may write on; the machine samples the flag at burst boundaries and appends the mail by its own act, because writing into the context mutates the machine and must be clocked by its single master. Outbound needs no mechanism at all: output is the world observing M as it grows, safe at *any* moment, even mid-burst, because the past cannot change. **The ratchet makes output free and input clocked.** The base's "I/O is a distinction in time" materializes as the two clock domains of one port — and delivery is polling underneath, exactly as in hardware, where a device only raises a line and the processor samples it at instruction boundaries.

The most telling discovery of this floor: waiting is not an operation. Idleness is legible from the tick boundary itself — the model ended its turn, asked nothing, no mail waits — so the loop parks, like an operating system's idle loop, woken by arrival or by the world closing. **An ordinary chat is exactly this machine**: end of turn, park, the user speaks, wake. Four lines of base end up explaining why chat is shaped the way it is.

## Floor 4: the registry — names over the log

Memory left a second tension behind: the machine could remember, but it could not *have*. Everything it made was buried in the trajectory — reachable by description, never identically reusable; work did not accumulate into capability. The machine had memory but no inventory. The resolution is the smallest mechanism that can carry ownership: a name.

Why a name is forced and similarity is not enough: reading tolerates associative addressing — a nearly-right episode is nearly-right knowledge. Execution does not: a nearly-right skill is the *wrong* skill, and version six instead of version seven is a wrong jump. The moment texts become executable, a second, exact addressing mode is forced — the same line that separates data load from instruction fetch in hardware; no processor fetches instructions by similarity. Addressing thus completes to three kinds, each with its own organ: physical (the generation number — the log's own order), semantic (a point in meaning-space — the embedder), symbolic (a name — a table, no model needed). Meaning finds; the name fetches exactly.

The registry holds one kind of entity — the named text: skills, personas, system prompts, tool code, no types. Binding is the only write, and the body rides in the call itself, so it lands on the log by the very act of binding — **only logged text can ever execute**. Rebinding is iteration: versions are immutable messages on the data plane; identity is a pointer on the control plane. "Editing" does not exist; supersession does — git refs over the reflog, the SSD's mapping table over immutable pages. And the machine's operation set stays frozen at five — recall, load, bind, spawn, compact, one per carrier of state: bound names never become tools, because no processor grows its decoder when a routine is defined. Loading is reading is calling — for this model, tool fetch and data load are the same operation; whether an arrived body is orders to follow or data to study is the reader's business, never the machine's.

## Floor 5: the agent table — many lives, one world

Spawn alone would be exec: the caller could become, never delegate — other selves, but only by dying. The actor model resolves this last tension, and cheaper than its classical ancestor, because the two scarcities that forced classical multitasking do not exist here. The model is conjured per burst, so agents never contend for it — no scheduler, no time slices, no priorities. And a context switch is free, by the ratchet: a parked agent is data at rest — nothing to save, nothing to restore, its cache prefix intact — so agents never exit; death is not a mechanism.

What *is* scarce is the world: one human, one port. The piece of the classical canon that survives is job control — a focus pointer, pointer-sized and mutable, deciding whose mailbox the world's lines land in and whose tokens stream out. The machine moves it itself only at spawn; every other move is the human's. Background output needs no policy at all: an agent's emission lands on its own context, and the context is the buffer — readable at any moment, because the past cannot change. A background agent that wants the human simply parks — the exact shape of SIGTTIN, gotten for free.

## The machine's time

The machine keeps five nested clocks; each level is a run of the level below, closed by a boundary with a named author:

| level | unit | boundary | boundary's author |
|---|---|---|---|
| 1 | micro-tick — one token | the next token | — |
| 2 | burst — one model call | stop: end_turn / budget cap / a question / preempted | the model / the cap / the model asking / the world via the loop |
| 3 | turn — bursts chained by tool calls | end_turn | the model |
| 4 | context (episode) | compaction | the fullness policy |
| 5 | trajectory (run) | world closes / time budget | the world / policy |

The machine's instruction is the burst, not the turn: mail is sampled at every burst boundary, including tool boundaries inside a minute-long turn, so the worst-case interrupt latency is one burst — the per-burst token cap doubles as the responsiveness bound, exactly as maximum instruction length bounds interrupt latency in a processor.

Interrupt handling is three policies over one mechanism, sampling the inbound line. Ordinary mail queues to the next boundary — the default. Urgent mail may preempt: abort the stream *between micro-ticks*, which is safe by the ratchet, since any prefix of M is a coherent state; the cut lands in M as an honest truncated message. Only compaction's projection is masked — and trivially so: it runs off the log, in the background, with nothing for the world to preempt; the agent's own bursts stay preemptible straight through a compaction.

## One form

Three design forks stand where "the other way also works": a projection seed versus a verbatim sliding window; polled versus injected delivery; an append-only log versus rewritable memory. Imagined in silicon, all three collapse into one decision — because each fork is about transport, and hardware history has already been through every one of them. Interrupts *are* polling underneath: a device raises a line, the processor samples it at instruction boundaries. Rewritable storage *is* append-only underneath: flash erases in blocks, SSD controllers remap instead of overwriting, journals and LSM-trees make the log primary and mutability a pointer table above it. And wired transport is verbatim — DMA — while transformation is a skill: the first fork thereby dissolves outright, projection and window revealed as the two ranges of one seam — the wired copy for the near past, the skill for the far.

The unified substrate: **a single-master, machine-clocked append log.** The data plane is immutable and moves by one mechanism — append; all of the world's mutability lives in pointer-sized flags and in skills, never in the transport fabric. This is the bottom of the reduction ladder — the one-move machine — independently confirmed three times by hardware evolution.

## What this buys

Not a new computer. A coordinate system, in which existing agents become points. Plain chat is the bare three-floor machine: end of turn, park, wake. RAG is memory with injected delivery — a second author of the context, mechanically the same channel as prompt injection, with the consequences that follow. MemGPT is the same memory hierarchy, designed top-down from the operating-system metaphor rather than derived bottom-up from the tension. Claude Code is the machine with tool-chained turns, mail sampled at tool boundaries, and compaction under its own name. Every mechanism of every harness either finds its place on this ladder — a floor, an implementation seam, or a policy — or stands exposed as what it always was: accretion without a cause.

Minimality here is not an aesthetic; it is a checkable property. Every entity answers the question *"what breaks if you are removed?"* — and for most of them the answer is not argued but *observed*: a flattened M breaks caching and the model's trust; a compaction that consumes unanswered input livelocks recall and hands its own summary the force of an order; a text marker without an intent bit executes casual mentions of itself. Round things roll. We tried the square ones — they didn't.

---

*The open edges are honestly open: the exact computational class of the machine with true whole-M reading is unknown (only bounds are proven); universality is borrowed from the weights. Each is waiting for its tension. The archive — the tier that survives power-off — needs no new structure at all: the carriers that outlive a compaction are already logs, so durability is a journal of the same appends and resurrection is a replay; adapters are wire formats over one two-verb contract. The computer closes the same way: bound `#!` code runs — a second executor forces the collapsed read/exec pair apart, and its sandbox is an adapter (a host subprocess or a container), never a redesign.*
