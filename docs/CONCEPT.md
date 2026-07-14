# ratchet machine — the concept

## 1. The base

A machine built around a rented LLM reduces to four lines — the machine is
the processor; the model is its one hired act per burst. Nothing above them
belongs to the base:

```
M            the messages — the machine's working memory (accumulator profile)
llm          llm : M -> token
micro-tick   M <- M · llm(M)
stop         message boundary convention (the model ends the burst itself)
```

None of these derives from the others, and none can be removed: without M
there is no state, without llm no transformation, without append no time,
without stop no boundaries. The base is the fixed point of iterated
deletion — remove every operation expressible by the others, refuse every
abstraction ("world", "author", "routine") not needed to state the rest —
and the implementation (`core/`, `machine/`, `adapters/`, `cmd/`) is its
literal transcription: an append-only working memory, a streaming model,
one burst loop.

Everything else is derived, not basic:

- **Input/output** — a distinction in *time* (before/after a burst), not in
  space. "Input message", "output message", "an llm call" are three readings of
  one log marked by stop moments.
- **Memory, ports, routines, frames, worlds** — floors built above the base.
  The base offers exactly two built-in tensions and no resolution.
  CAPACITY: M is finite and no operation clears it — a property of M;
  the floors resolve it. POROSITY: M is one tape — llm reads the whole
  context with no type distinction, so the world's text is
  indistinguishable from a command and the program can read the context
  it runs from — a property of llm; the immune system resolves it (the
  percept seal and the trust axis, the reflex riders, the no-silent-loss
  laws — CANON §5/§6/§7/§11). Neither tension derives from the other,
  and every mechanism above the base answers exactly one of them.
- **The move-operation ladder** — store/load/out/in/halt/wait collapse to
  memory-mapped moves, then to a single transport-triggered move, and at the
  bottom of the ladder sits the token-level micro-tick.

Two seams where the API bends the theory (see README): messages-API roles are
an artifact (M maps onto a single user turn), and the API is not
re-called per token — autoregressive decoding inside the model server already
*is* the micro-tick loop; streaming just lets us watch M grow.

## 2. What the machine IS

> **ratchet machine = a classical append-only rewriting system (Lag/tag/Post
> family) instantiated with an enormous learned finite-state model. Its power
> scales with the append budget, and reaches universality only under
> context/precision scaling assumptions, with the weights acting as
> preloaded structure.**

Load-bearing facts, against primary sources (§6):

1. **The loop is prior art, formalized twice.** {append the model's token to
   a growing sequence; read the concatenation each step; terminate at a stop
   token} is the standard formal model of prompted autoregressive decoding
   (Qiu et al., ICLR 2025). With the only realizable model — a bounded
   *advancing* context window — the system corresponds to a **Lag system**
   (Wang 1963), a classical model long known to be computationally universal,
   kin to tag systems and Post canonical systems (Schuurmans, Dai, Zanini
   2024). The correspondence holds precisely for a sliding window and greedy
   decoding.
2. **Power = append budget.** A linear number of decoding steps keeps the
   machine within the context-sensitive languages — an *unconditional*,
   model-independent cap (linear append = linear space). Polynomially many
   steps land in the neighborhood of P (quote bounds, not equalities). Zero
   steps — the bare model — is TC⁰ per tick.
3. **Universality is borrowed, not structural.** Pérez-style
   Turing-completeness results are scaling-family results (growing context or
   precision); they do not establish universality of any fixed deployed
   model. A fixed-precision, fixed-window model has a finite configuration
   space — at most a finite-state machine. The routes back to universality
   all pass through the model's weights as preloaded structure. Computability
   theory already has a name for restricted devices that are universal only
   with preloaded tape structure: **weak universality** (Rule 110,
   Cook/Wolfram; Neary–Woods). The analogy stretches in degree — periodic
   backgrounds carry zero-density information, weights carry enormous
   information — but the *kind* of relation is the same: borrowed power.
4. **Write restriction alone weakens nothing.** Non-erasing TMs (Shannon,
   Wang) and even non-writing machines (Minsky) are universal; queue automata
   (append at back, consume at front) are TM-equivalent. So "append-only" by
   itself is no weakening — the weakening comes from the *finite* context
   plus bounded model, i.e. from restriction.

## 3. What the machine is NOT

Not an "inversion of the Turing machine" — the facts refuse every reading
of that framing:

- **The head is the same kind of object, bigger.** A deterministic language
  model conditioning on bounded-length strings is *formally equivalent to a
  finite automaton* (Schuurmans 2023). One forward pass of a log-precision
  transformer is simulable by constant-depth logspace-uniform threshold
  circuits — uniform TC⁰ (Merrill & Sabharwal 2023). Per micro-tick the
  model is a very weak circuit class, the same category as the TM's finite
  control; only the *degree* ("vast") differs.
- **Control flow lives in the loop, not in the model.** Transformers
  answering immediately cannot solve graph connectivity or simulate general
  finite-state machines; intermediate generation "fundamentally extends the
  computational power", and the increase depends crucially on the number of
  appended tokens (Merrill & Sabharwal, ICLR 2024). And a TM's transition
  table is also "inside the model", so the contrast is ill-posed anyway.
- **Stochasticity is a decoding knob, not an essence.** Every universality
  construction sets temperature to zero — and the Turing side is not
  seamless either (NDTMs and probabilistic TMs are standard).

In one sentence: a device with a linear append budget is capped strictly
below Turing power regardless of what sits inside the model, and every
route back to universality requires scaling idealizations plus the weights
as preloaded advice — "inversion" mistakes a restriction-with-vast-advice
for a dual.

## 4. What is genuinely distinctive

Four properties worth building on — none of them "anti-Turing":

1. **The past is immutable.** Growth is append-only; the context is
   simultaneously the machine's full trace. Nothing is ever destroyed. (This
   is the axiom the name encodes: a ratchet clicks forward only —
   irreversibility is mechanics, not policy.)
2. **Power lives in the loop, not in the model.** The model is a huge constant;
   time (appended tokens) is the machine's only growable resource. The append
   budget *is* the power dial: 0 → TC⁰, linear → ≤ CSL, polynomial → ~P,
   scaled context → universal. No classical architecture makes this dial so
   explicit.
3. **Two built-in tensions.** M is finite and no base operation clears
   it — every capacity architecture above the base (paging, compacting,
   summarizing, external memory) is a response to this first pressure.
   And M is one tape readable by its own program — every immune
   mechanism (provenance seals, trust derivation, loss honesty) is a
   response to the second. Together they make the base a clean
   foundation for classifying agent architectures by *how they spend
   the append budget and how they resolve both tensions*.
4. **The orbit is written in M.** The machine is a discrete-time
   dynamical system — state: the context; evolution: the micro-tick;
   deterministic at temperature 0, a sample path otherwise. In a rewritable
   machine, state, trace and trajectory are three different objects; the
   ratchet makes them coincide within one episode (every state contains its
   predecessors as prefixes), so the machine materializes its own orbit.
   compaction is a dissipation event — the projection contracts the compacted
   prefix onto one seed, irreversibly — the one point where the state
   stops carrying its history. Memory is therefore the trajectory made
   durable across dissipation events: each episode one continuous stretch
   between checkpoints, the log the full orbit of the run.

## 5. Open questions

- The exact complexity class of the *literal* ratchet machine — finite-precision
  model with genuinely whole-M attention over a growing context (no sliding
  window) and an unbounded append budget — is open; only bounds are safe,
  "exactly DCSL" and "exactly P" are not.
- Prior art for the *framing* (Karpathy's "LLM OS", MemGPT, neural Turing
  machines, differentiable neural computers) is unassessed either way.
- Is there a formal treatment of LLM weights as non-uniform advice — an
  information-dense analog of weak universality's periodic backgrounds — that
  quantifies how much capability is borrowed from the weights versus computed
  in the loop?
- Does temperature > 0 change the machine class at all (a BPP-style
  average-case gain, a probabilistic-automaton characterization), or is it
  provably power-neutral, as classical computability suggests?
- Are the floors forced for every model family, or only for attention? A
  state-space model (Mamba/RWKV family) compacts the past into a fixed-size
  state at every tick — a continuous compaction, dissipation per-tick instead of
  a rare boundary event. The base survives the swap (llm : M -> token
  admits any causal model), but the floor economics — whole-M read,
  discrete compaction, memory as episodes between compactions — are attention's. Whether
  the discrete-compaction architecture is *the* efficient form or one of two
  rolling wheels is open; the same deletion discipline that fixes the base
  applies to any "only one way" claim here.
- How far does the VOLUME go? The boot volume already projects files into
  bindings at power-on (CANON §13), and a mounted call projects bindings
  into mnt/ files — one record dialect both ways. The open direction is a
  STANDING projection: the registry surfaced as a live folder on any host
  (a directory, a docker bind, a network share), reads mapping to lookup
  and writes to record, so the machine's names ride any tool that speaks
  files. What holds it back is the write half's provenance — a file edit
  has no journaled author, and the registry's law is that every version
  rides the trajectory.

## 6. The hardware form: one transport

The floors expose three seams where an alternative also works:
projection-compaction vs window-compaction, polling vs interrupt delivery,
append-only memory vs a rewritable store. Imagined in hardware, the three
collapse into one decision, because each seam is about the same thing —
transport, how data crosses a boundary (an episode, the world, storage).
Hardware history has been through every one of them:

- **Interrupts are polling underneath.** A device never writes into the
  pipeline or the register file; it raises a line, and the processor
  samples that line at instruction boundaries and performs the transfer
  itself. (The memory bus is a different story — DMA engines do win
  arbitration and write RAM directly, so the single-master claim is
  about the registers, not the bus. M is register-like in exactly this respect:
  no one but the model's loop ever writes it.) Our stop boundaries are
  those instruction boundaries; recall's doorbell is the line. The
  interrupt basis (I) is an abstraction built over polling mechanics
  (P), never a mechanism of its own.
- **Rewritable storage is append-only underneath.** Flash erases in
  blocks; SSD controllers remap instead of overwriting; journals,
  LSM-trees and CoW filesystems make the log primary and mutability a
  small pointer table over it. The ratchet is storage physics, not a
  stylistic preference. A rewritable M, if universality ever demands one,
  is an index over the memory log — mutable pointers to immutable episodes —
  not a second kind of store.
- **Bulk transport is verbatim underneath; transformation is a skill.**
  Hardware ships mechanisms, not policies: the wired way to cross a compaction
  boundary is a verbatim copy (the window / DMA); semantic projection is
  microcode — a burst run by the model itself. Projection-vs-window is
  therefore not a fork but two ranges of one seam — the near past crosses
  by the wired copy (the tail after the cut, bit-for-bit, tool calls
  keeping their machine form), the far past by the skill (a past-tense
  summary landing at the top of the fresh context). machine/compact.ts is
  built this way, and the split carries a doctrine with it: compaction is
  data-plane only — it rewrites the context and never touches control
  flow (no burst granted at the seam, nothing ever answers a summary; the
  cut never divides an open exchange, so unanswered input always crosses
  verbatim). Position and a granted turn are what hand a summary
  illocutionary force; the mechanism, not the phrasing, is what keeps
  that force at zero.

The unified substrate, then: **a single-master, machine-clocked append
log**. Data plane: append-only everywhere — M, memory episodes, the port's
RX buffer. Control plane: the only mutable state is pointer-sized — flags,
indices, limits. All flexibility lives in skills and pointers, none in
the transport fabric. This is the bottom of the reduction ladder (the
one-move, transport-triggered machine). Hardware has converged on it
three times independently: sampled interrupt lines (delivery),
log-structured storage (persistence), and — one level below the tokens —
the KV cache, the decode loop's real state: an append-only log of
per-token tensors, appended every micro-tick, never rewritten, read
whole by attention each tick, and managed in production (paged
attention) exactly as prescribed here — immutable pages plus a mutable
pointer table, an index over the log. The serving stack did not adopt
this substrate from theory; it converged on it under load, which is the
strongest confirmation available. TTA processors add an existence
proof, not a convergence: the one-move machine is buildable, but
general-purpose hardware kept richer instruction sets (code density,
compiler complexity), so TTA stands as precedent only.

Prescriptions this fixes for the floors:

1. **compaction** — a checkpoint advancing behind the live cursor, never an
   event on the agent's timeline: the mechanism is a verbatim copy (the
   tail after the cut), the projection is a skill summarizing the
   departing prefix, and the whole thing is writeback — it runs in the
   background between two watermarks (past the low one, snapshot and
   project while work continues; the blocking wait exists only as direct
   reclaim at the window itself), exactly as an OS pages ahead of
   allocation so applications never block on swap. The ratchet makes
   this cheaper than the OS has it: writeback over an append-only
   context needs no copy-on-write — a snapshot is a pointer, any prefix
   of M is coherent forever (machine/compact.ts + machine.ts).
2. **world** (core/port.ts) — the world writes to the
   port's RX buffer and raises a flag; the machine samples flags at burst
   boundaries and appends by its own act. Interrupt-style delivery may be
   built as a convenience over this, never as a second author of M. The
   TX direction needs no mechanism at all: output is the world observing
   the append-only M, safe at any moment because the past cannot
   change — the ratchet makes reading free and writing clocked.
3. **memory** — rewritable M, if ever needed, is an index
   over the immutable log, not a mutable store. This route is closed-form,
   not hope: a queue automaton — an append-only M plus one consuming
   pointer — is already TM-equivalent (§2, fact 4), so the substrate
   {append-only data plane + pointer-sized control plane} suffices for
   universality in principle. What stays open is only the class of the
   concrete machine with its finite model (§5).

## 7. Sources

Primary results the claims rest on:

- Merrill & Sabharwal, *The Expressive Power of Transformers with Chain of
  Thought*, ICLR 2024 — https://arxiv.org/abs/2310.07923 (immediate-answer
  impossibility; linear CoT ⊆ CSL)
- Merrill & Sabharwal, *Log-Precision Transformers are Uniform TC⁰*, TACL
  2023 — https://arxiv.org/abs/2207.00729
- Schuurmans, *Memory Augmented Large Language Models are Computationally
  Universal*, 2023 — https://arxiv.org/abs/2301.04589 (bounded LM ≡ finite
  automaton; temperature-0 in the construction)
- Schuurmans, Dai, Zanini, *Autoregressive Large Language Models are
  Computationally Universal*, 2024 — https://arxiv.org/abs/2410.03170 (Lag
  system correspondence; advancing-window decoding)
- Qiu et al., ICLR 2025 — https://arxiv.org/abs/2411.01992 (formalization of
  prompted autoregressive decoding with stop token)
- Position paper on context management and computational power, ICML 2026 —
  https://arxiv.org/abs/2605.19514 (scaling-family critique of
  Turing-completeness claims; recent, less accumulated scrutiny)
- Woods & Neary, *The complexity of small universal Turing machines: a
  survey*, TCS 2009 — https://arxiv.org/pdf/1110.2230 (non-erasing TMs of
  Shannon/Wang/Minsky; weak universality)
- Pérez, Barceló, Marinkovic, *Attention is Turing-Complete*, JMLR 2021 —
  https://jmlr.org/papers/v22/20-302.html (arbitrary-precision requirement;
  "the model alone is universal" does not follow)

Caveats on the whole evidence base: most separations are conditional on
standard conjectures (TC⁰ ≠ NC¹, L ≠ P) and proven in the log-precision
idealization; real constant-precision models are, if anything, weaker. All
results concern expressivity of model classes, not learnability or what
trained models reliably execute.
