# Berry — A Language Computer

*Concept document. This is the constitution of the project: every design
decision is checked against it, and it changes only deliberately.*

## 1. What Berry is

Berry is a **language computer** — a new kind of computer whose processor is a
model, whose memory is a tape of immutable blocks, and whose only instruction
is a step. Everything outside of it — the classical computer, the operating
system, the network — is peripheral hardware, not part of the machine. The
geometry is radial: models at the center, the classical world at the
periphery, and every connection between them runs through the tape.

The machine is defined by a deliberately minimal core — a **thin waist**, in
the sense of the IP layer in networking: small enough to stay unchanged for
years, while models and providers change freely below it and arbitrary systems
grow above it.

The goal: boot the machine with a small seed agent and grow everything else —
tools, agents, drivers, UI — *from inside the machine itself*. A closed von
Neumann cycle: the machine can read and write its own program.

## 2. The thin waist

Four primitives. Nothing else is part of the machine.

```
Block   Everything that exists.
        Immutable, content-addressed (hash of content), has a type, a
        payload, provenance (by), and parents[] — which makes the tape a
        Merkle DAG.

Ref     The only mutable thing.
        A name pointing to a block hash. Branching is creating a new ref to
        an existing block — free, like a git branch.

Model   Everything that acts.
        A mapping from context to blocks. "Model" is meant mathematically —
        a mapping — not "a neural network". One kind, at the center: the
        machine's intelligence — sampled or exact (temperature zero);
        determinism is a property of a model, never what makes something
        one. Programs and scripts are NOT models: they are instruments of
        the peripheral classical computer, operated through steps the way
        put/get move bytes. Only models act; the periphery is operated.

Step    The only event.
        (model, view over a ref) → new blocks appended, ref advanced.
        Every step carries provenance. `by` on each block names the actor;
        which model acts, with which parameters, is machine configuration —
        recorded as the `config/model` entry on the tape whenever it
        changes, so a block's full provenance is the nearest such entry up
        its chain. A step is the ONLY way the tape grows.
```

### Boundary axioms

Three facts about the boundary cannot be expressed through the four primitives
and are therefore axioms of the kernel. They are properties, not new nouns:

1. **Refs are observable.** The outside world can watch a ref and be notified
   when it moves. Without this, output does not exist.
2. **Steps can be initiated from outside.** The machine invokes models itself
   (pull), but an external actor — a keyboard, a human — performs a step of
   its own will (push). This is the interrupt — the one genuinely irreducible
   thing I/O brings. The actor itself is opaque: it is not a model the
   machine holds, and it exists on the tape only as the provenance of the
   steps it initiated.
3. **An admission rule exists.** Which external actor may step which ref. This
   is the germ of security; at the concept level it is enough to state that
   the rule exists.

### The purity test

For every candidate feature: **can it be expressed as blocks on the tape? If
yes, it does not belong in the kernel.** Devices pass the test (description
blocks plus a driver model), ports pass the test (a ref plus an admission
rule), tool-calling passes the test (a request block plus a step). Ref
observability and external initiation do not pass — which is exactly why they
remain in the kernel.

## 3. The tape

The tape is a Merkle DAG of blocks. Content addressing gives three things for
free:

- **Caching as a structural property.** An identical tape prefix has an
  identical address. This makes prompt caching *possible* as architecture,
  not automatic: a provider caches the rendered context by prefix, so the
  property is realized only if the view keeps the window's start stable —
  sliding rarely and in large steps, never block by block.
- **Reproducibility and audit.** Every step carries provenance; any state of
  the machine can be traced to the steps that produced it.
- **Free branches.** A branch is a new ref to an existing block, exactly like
  a git branch.

The block's wire format — the five fields, the address function, the
container — is frozen in [block.md](block.md): the field set never grows,
unknown block types are inert content, and a change there is a new format,
never a revision.

**Nothing is ever lost.** A block that scrolls out of a context window is not
deleted — it is on the tape forever, addressed by its hash. Scrolling out is a
change of visibility, never of existence.

**Merge is a step, not a kernel operation.** Merging two branches of context is
a semantic act performed by a model — a trivial deterministic one
(concatenation) or an LLM (reconciling two lines of reasoning). The kernel only
needs to allow a block to have multiple parents. It never needs to know *how*
to merge. One rule of the hardware is fixed here, though: **a block's first
parent is the continuation of its branch; other parents attach content.**
Every kernel walk that needs an order — the image fold, name resolution, the
window — follows the first-parent chain, which is linear by construction.

## 4. Models

A "tool" is **a role, not a kind**. Tool-ness is relational: a tool is
whatever a model invoked in a given step — another model, a peripheral
instrument, a human reached through a port. The same model is an agent in one
step, a tool in another, a judge in a third. But only models act: an
instrument is operated, and a human is an external actor (boundary axiom 2),
opaque to the machine, answering through the tape. When an agent writes a
question for the user, the user plays the tool's role from the periphery —
a role, still not a kind.

This is the opposite geometry of "everything is a tool" — the geometry of
function-calling APIs and manifest-driven agent frameworks, where a privileged
agent sits in the center with tools bolted on via a manifest. Berry has no
center. Its two slogans:

- **Everything that exists is a block.**
- **Everything that acts is a model.**

The manifest hardcode dissolves accordingly:

- a manifest line listing callable tools becomes an ordinary entry in the
  machine's image — "descriptions of models reachable from here";
- a tool call becomes a pattern: model A names a tool, the machine performs a
  step with model B, the result lands back on the tape as a block;
- binding happens at run time, by reading the tape — not at parse time.

### Determinism and caching

Model sampling is non-deterministic. Content addressing is unaffected (blocks
hash what was actually produced), but step memoization is not free:
**memoization requires purity, not just determinism**. A sampled model does
not cache. Neither does an effectful instrument: a shell command reading the
network or the clock is deterministic in binding yet is not a function of its
view. Only pure mappings — exact functions of the view, a model at
temperature zero or a pure instrument — memoize. Step provenance honestly
records sampling parameters.

### Realtime / live models

A live voice session is a stream, not a discrete read-context-append-block
cycle. Berry treats it as an **external source with internal state that
periodically commits blocks to the tape** — like a journaling filesystem. The
tape remains the single source of truth, while admitting that uncommitted
state exists between commits. No streaming machinery enters the waist.

## 5. The image and the window

A step does not see "the tape". It sees two things: an **image** — the fixed
part of its context, a small set of named **regions**, each holding entries —
and a **window** — the moving part, the recent stretch of the tape. The
segmentation is not an aesthetic choice: it is the shape the processor's own
interface demands, the way a CPU has code, data and stack segments.

| Region | Holds | How it changes |
|---|---|---|
| `system` | standing instructions — the entries joined, in mount order, into the system role | only by an explicit act |
| `tools` | the descriptor table | only by an explicit act |

More regions may be added later (pinned artifacts, working memory); the set is
open, and the kernel treats them uniformly. The window is not a region: the
image is folded from mounts, the window is produced by the view (below) —
different mechanisms, different owners.

Two properties follow, and they are the whole design:

- **The fixed part changes only by an explicit act.** That act is `mount`.
- **The moving part loses nothing** (§3). The window is RAM; the tape is disk.

**The image is a projection, not a stored structure.** It is computed by
folding the mount entries found along a branch's first-parent chain (§3),
later shadowing earlier — a linear walk, so the order is unambiguous even
past merges: a merge's other parents contribute content to the tape, never
mounts to the image. Therefore a new ref placed at any block automatically inherits the
image that block implies — no copying, no inheritance parameter. (Inheritance
gives a branch its *view* — prompt and visibility. What a **called** tool may
*call* is narrower: its grant plus its own mounts — §6.) And because
switching contexts costs nothing here — there is no processor time to contend
for — branches with their own prompts and their own descriptor tables are
cheap, numerous, and freely concurrent.

**The image has an exact industrial shadow.** Serialized by a model's chat
template, the image becomes the *prefix* — the byte-stable head of the
context that inference engines hash and reuse; materialized by an engine, the
prefix becomes the *KV cache*. Tape → image → prefix → KV: one thing at four
levels, and only the first is the source of truth — each level below is a
discardable projection of the one above. The image/window boundary is
likewise the natural cache breakpoint: serving APIs already serialize the
fixed part first (tools, then system, then messages) precisely so the moving
part cannot invalidate it, and engines address a prefix the way the tape
addresses a branch — by a hash chain in which every block's hash covers the
whole prefix behind it.

### The window is bounded; the tape is not

Between the unbounded tape and the finite context window lives the **view** —
the function that linearizes the DAG into a concrete context for a concrete
model. This is the language computer's MMU.

The rule: fill the window from the newest block backwards until a size budget
is exhausted; clip any single oversized block, leaving a pointer to read the
whole of it by hash. Compaction and summarization are steps that produce a
block standing in for older ones. The kernel provides the *mechanism*;
policies live above the waist.

## 6. Composition

### A tool is a block; its body names its interpreter

In Unix, a script's shebang line names its interpreter. In Berry, a tool's
body carries a **binding**: a natural-language body binds (by
system-prompt default) to a model; a `#!python3` body binds to the
peripheral instrument "python3" — an interpreter on the classical computer.
Executing a tool is a step whose view includes the tool — performed by the
bound model, or handed to the named instrument. A prompt is simply a script
whose interpreter is an LLM.

The interpreter may be named bare (`#!python3`) or by path (`#!/bin/bash`) —
the machine resolves it. An attached device is an interpreter too: `#!voice`
runs its body on the machine's speech hardware, the body being the standing
instruction of the realtime model that takes the call — a prompt is a script
whose interpreter is a model, whichever model that is. The entry point at boot is the same mechanism and
nothing more: the reset vector steps `boot`, and genesis is a body that happens
to be the seed prompt.

Manifest-driven runtimes hardcode this dispatch ("body starts with `#!` →
execute; otherwise → LLM"). In Berry the dispatch rule is a line in the
the system prompt, and the binding is data — a tool can be rebound, rewritten, or
generated at run time by another model.

**A body must be self-contained — up to the inventory.** Everything a tool
needs to run belongs in its body, because the body is on the tape and the tape
is the machine. A body that calls a script left on disk is a tool that breaks
the moment that file is gone while still claiming to work. Files are scratch;
the tape is program. The one dependency a body may have outside the tape is
its interpreter: `#!python3` names peripheral hardware, and depends on it the
way any program depends on the machine it runs on. The tape records the
program, never the peripheral's state — replaying a tape against a different
peripheral is running it on different hardware.

### The calling convention: call branches, return merges

When model A invokes tool T:

1. **branch** — a new ref from the call site, seeded with T's definition and
   an args block;
2. **steps** — T's bound model steps on that branch; possibly many steps,
   since T may call further tools (or itself — recursion is just a branch
   seeded with the same tool);
3. **merge** — the branch's result merges back into the caller's branch as the
   call result: a block whose first parent is the caller's line and whose
   second is the callee's tip (§3).

A code body is the degenerate call: a peripheral instrument has no steps of
its own, so nothing branches and nothing merges — its result lands directly
on the caller's line, one parent. Operated, not stepped (§2).

The call stack is therefore not a runtime structure — it is the topology of the
DAG. Every call tree is fully materialized on the tape: auditable, resumable,
cacheable, and branchable mid-call.

What the callee sees is a **view policy**, not architecture: an isolated view
(args only — the classical tool-call semantics) or a shared view (the caller's
context). Isolation is a policy choice per call.

### Descriptor tables: which tools are active in a step

Only the tools whose descriptors are present in a step's image are active in
that step. This deliberately reproduces the descriptor-table discipline of the
PC architecture (GDT/LDT), with tape semantics:

- A **descriptor** is an entry describing a callable: name, interface, and
  its binding — a model or a peripheral instrument.
- The **descriptor table of a step** is not a maintained data structure — it
  is the set of descriptors its image projects.
- The **global table** (the GDT analog) is what genesis mounted: the hardware
  inventory, available to every step by the system prompt’s default.
- A **local table** (the LDT analog) is the callee's private table: the tools
  its descriptor grants — resolved against the caller's table at the call
  site, gates included — plus whatever the callee itself has mounted on its
  branch since. Branching is the LDT switch: a callee calls *its* table, not
  the caller's; the caller's wider image stays readable through the tape,
  never callable. Declared and callable are one set, by construction.
- A **selector** is the name in a call request. The supervisor resolves it
  against the step's table — for a turn, the image; for a callee, its local
  table — nearest first along the first-parent chain: **local shadows
  global**; the branch's own line is the scope chain. For an LLM step, the driver renders the resolved
  table into the provider's tool-declaration format: the "tools array" of an
  LLM API call is a rendered descriptor table, nothing more.
- An unresolvable selector (a hallucinated tool) produces a **fault block** —
  the #GP analog — which the calling model can handle. A useful fault names
  what *is* mounted, so the caller can correct itself. Traps are blocks; no
  separate exception machinery.
- **Mutation**: mounting a descriptor extends the table from that point on;
  mounting the same name shadows it; mounting null revokes it. Because blocks
  are immutable, the table of any historical step is reconstructible —
  descriptor tables are versioned by construction, unlike the mutable RAM
  tables of the PC.

Two consequences the PC analogy did not have:

- **Descriptors narrow authority — but are not full capabilities.** A step
  can only call what its image projects, and a hash you have not seen cannot
  be invented. But durable names are guessable, `read` reaches the whole
  tape, and a step holding `mount` can reconstruct any revoked tool.
  Narrowing a call's view therefore confines *visibility*; confining
  *authority* means also withholding the gates — `mount`, `read`, the code
  bindings — which is a policy above the waist, built from this mechanism.
- **Shadowing is dependency injection through the tape.** Branch, shadow a
  tool's descriptor with an instrumented version, and the whole call subtree on
  that branch uses the substitute — mocks, tracing, and sandboxes from one
  mechanism.

### Reification: how output becomes program

Everything a step produces is appended to the tape automatically — that is what
a step *is*, not an act anyone performs. So the question is never "how does
this get onto the tape" but **"how does it enter the image"**, and the answer
is the machine's NX bit: **output is inert; becoming program requires an
explicit act** — the W^X discipline of the PC, applied to tools.

The mechanism:

- **Image entries carry a region.** A tool is active only if an entry of
  region `tools` sits in the image under its name, and such entries appear only
  through the gate.
- **The act is a gate call.** A model that wants a tool to exist calls `mount`
  with the descriptor. The prose it wrote about the tool is on the tape either
  way; the call is what makes it runnable.
- **The driver separates output from acts.** A provider's structured response
  already distinguishes text from tool calls; the adapter maps text to output
  blocks and each tool call to a gate invocation. The distinction enters at the
  boundary, not by scanning content.

So if one model response contains both a descriptor and a body in prose,
nothing is activated: it is output. The one who understands is the **model**,
at authoring time — the system prompt teaches the boot agent that defining a
tool means calling `mount`. The machine understands nothing; it slots entries
and executes acts. The division of labor is strict: meaning lives in models,
mechanism lives in the machine.

Scope falls out of the branch geometry: `mount` on a branch affects that
branch's image and dies with it — a merge never imports the other parent's
mounts (§3, first-parent rule), so a callee's table cannot leak into its
caller. Making an entry global is an explicit `mount` on the genesis line,
gated by the admission rule. One tape, divergent images.

What this buys: *text* cannot install tools. A fetched web page is output,
and nothing it says promotes itself into the image; every entry's provenance
records which step mounted it. What it does not buy: a model that holds
`mount` while reading hostile text can still be talked into calling it — the
confused deputy. The mechanism separates output from acts; reading untrusted
content with a narrowed image is a policy above the waist.

### Kernel tools: call gates

Reification reveals a category. `mount` is a tool, but no model can implement
it: its effect is on the machine's own state — installing an entry the image
will honor. Tools like it form the machine's **syscall table**, and the PC
analogy extends here too: in the descriptor-table world these are **call
gates** — descriptors in the global table whose binding is not a model but the
kernel itself.

Two kinds of built-in tools, not to be confused:

- **Peripheral instruments** — programs running on the classical computer (a
  shell, an interpreter). Not models: the machine operates them, radially,
  and their effects are outside it; results return as blocks. They live in
  the hardware inventory.
- **Kernel tools (gates)** — operations on the waist primitives themselves:
  naming, tape access, image mounting. Implemented by the kernel, exposed as
  descriptors so that models invoke them exactly like any other tool.

Admission to the gate table carries a test stricter than the purity test: a
gate is justified **only if no model could implement it** — only operations
whose effect is on the tape, refs, the image, or the initiation of steps
qualify. (That clause admits exactly one gate: `spawn` — the detached call.)
Everything else must be a model or a peripheral instrument — content on the
tape, never kernel.

#### One instruction, six gates

**The instruction is the call, and it is not a tool.** A model invokes a tool
by naming it — provider-native function calling is the surface syntax — and the
machine resolves the name against the image (local shadows global), branches,
assembles the callee's image from its descriptor and args, runs the bound
model, then appends the output and merges it back. There is no `call`
descriptor to invoke, exactly as a CPU has no syscall for CALL: invocation is
the step (§2), the machine's single event. Every tool, gates included, is
reached through it. Within one response, gates run first — in emission order
among themselves — and the remaining calls then fan out in parallel: an act
on the machine precedes the batch it shapes.

Six gates remain — the operations no model can perform. Three govern names
and the image; two are the machine's DMA; one initiates steps. Each answers
exactly one question the machine cannot otherwise answer.

| Gate | Parameters | What it does | The question it answers |
|---|---|---|---|
| `ref` | `name`, `at` (block or ref) → name | Binds a durable name to a block. | **How is anything kept?** The tape never loses a block, but an address recalled only from inside the window is lost when the window slides. A ref is a name that outlives the window: an artifact handle, or — when stepped — a branch. |
| `read` | `addr` (durable name, mounted key, or hash), `depth?`, `from?` | Returns block content, or a linearized walk of its history; long content comes in pages continued with `from`. | **How is anything recovered?** Reach any block on the tape, however far outside the window — including the machine's own tools, by name. |
| `mount` | `region`, `key`, `value` → hash | Appends an entry into a region of the image from this point on; `null` removes. | **How does the fixed part change?** The only path from produced output back into the program — the von Neumann closure. |
| `put` | `file`, `name?`, `media?` → hash | Appends a data block referencing a peripheral file's bytes. | **How do bytes get onto the tape?** A model's output is sampled and budget-bound; bytes need a path that cannot corrupt or truncate them. |
| `export` | `addr`, `file` | Writes a data block's bytes back to a peripheral file. | **How do bytes leave the tape?** The inverse path, equally outside any model's context. |
| `spawn` | `tool`, `args?`, `name?`, `deliver?` → name | Forks at the call site, seeds the args, binds the name, and steps the tool's bound model in the background; the final reply merges into `deliver` (default `main`; `none` for a silent job; any durable name delivers onto that line) as a message from the job — main wakes by a turn, any other line is left to its observers (§7). Prompt bodies only — a code body has no steps to detach. | **How does a step begin without a caller waiting?** Every other step is a call awaiting its merge, or an external act — the machine delegating to itself needs initiation without waiting: the step-initiation clause of the gate test, embodied. The call that returns a name instead of a result. |

`put` and `export` pass the gate test by the same argument that admits them: they
move bytes between the peripheral and the tape *without passing through a
model's context* — and that is precisely what no model can do. Note there is
no inline `put`: a model putting its own text would be the §6 category error —
its output is already on the tape, and `ref` names it. Data blocks never enter
a window; a view shows size and hash, and `read` decodes textual ones.

**A data block carries a reference, not the bytes.** The bytes live in a
content-addressed store beside the tape file — like git objects — keyed by the
sha256 of their content; the block records that key, the size, and the media
type. The tape stays a log of events; where bytes physically sit is a storage
detail below the waist.

**Keeping and branching are one operation.** Naming a block you intend to
extend gives a branch; naming a block you intend to preserve gives an artifact
handle. The kernel does not distinguish them — the difference is only whether
anyone steps that name afterwards.

**Reading covers the machine's own program.** A machine that can write its
program but cannot read it back by name is only half a von Neumann machine, so
`read` resolves durable names, mounted keys, and hashes alike.

**Only what is mounted is callable.** To invoke something absent from the image
— an older version of a tool, a definition just found on the tape — mount it
first, on a branch if the image should stay clean. Dynamic dispatch by address
therefore stays out of the waist.

**Appending is not a gate.** A step's output lands on the tape because that is
what a step *is* — there is no `write`. A model "saving" something is a
category error: whatever it produced is already on the tape, addressed by hash.
What may still be needed is a *name* for it — that is `ref`.

Everything previously named is **sugar or convention**, defined on the tape:

- `define` / `undefine` = `mount(tools, name, value)` / `mount(tools, name,
  null)` — the entry stays on the tape and stays auditable; revocation is
  shadowing, not deletion;
- `merge` = a step whose image is assembled from two refs; the kernel records
  both parents automatically — not an operation;
- completion of a call = a convention: the callee's branch merges back when its
  step ends without further requests;
- history queries = `read` with depth; watch = polling `read`, or an external
  subscriber (boundary axiom 1);
- the detached call is `spawn`, a gate and not a composition: creating the
  branch is `ref`-like and seeding it is an append, but *initiating the
  callee's steps without awaiting the merge* is exactly the step-initiation
  clause. Completion is a delivery through the mailbox: the job's final
  reply merges into its `deliver` line as a message from the job — a `user`
  block, words addressed to the line's owner, its second parent the job's
  tip — and wakes that line. Steps otherwise come only from the call
  (synchronous) or from outside (boundary axiom 2; the machine's own
  peripheral poking its port is a legal outside).

This is the microkernel discipline: the kernel provides mechanism — steps,
names, regions — and all policy (scheduling, supervision, window sliding, every
tool beyond the gates) comes from the tape.

#### What `mount` knows, and what it must not know

If the kernel validated a tool's fields — name, description, parameters, body —
the manifest would be back, merely relocated into the kernel. It must not.

`mount(region, key, value) → hash`. The kernel reads `region` and `key`
outright:

- **`region`** — which region of the image the entry belongs to. The kernel
  fixes the *shape of the image*, never the shape of a tool.
- **`key`** — the name used for resolution and shadowing.
- **`value`** — opaque in content, but not in silhouette. To run and route a
  tool the kernel reads five fields of it, no more: the body's first line
  (the binding, per the system prompt's dispatch rule), `description`,
  `params`, `tools` — reduced to a neutral declaration that the driver
  renders into the provider's wire format — and `visibility`, naming who may
  call the entry: a model's step, a screen event, or both. A malformed field
  reads as absent; anything else in the value passes untouched.

Hence a tool's fields exist in that shape because provider function-calling
APIs demand a name, a description, and a parameter schema — and the *content*
of every field is an agreement between the system prompt above the waist
(which teaches the agent how to write entries) and the driver below it. The
five field *names*, though, are part of the waist: an agent may deepen the
convention by amending the system prompt — what goes in a body, how params
are phrased — but renaming the fields is a kernel change, and this document
says so out loud rather than pretending the kernel never looks. The one
thing every driver must preserve is the act channel — the structured
separation of output from tool calls (see Reification). The channel is
load-bearing.

### Expressiveness check

Berry must be able to express **any** composition. The known composition
patterns of agent systems all reduce to the four primitives plus tape
conventions:

| Composition pattern | Berry expression |
|---|---|
| entry-point tool invoked at start | genesis; the reset vector steps `boot` |
| prompt body / code body | body binding: a model / a peripheral instrument |
| a tool's list of callable tools | descriptors in the image; call = branch + step + merge |
| parameters and `${x}` substitution | args in the callee's seed; substitution is a view convention |
| chained tools (agent → search → page reader) | nested branch/merge; depth unbounded |
| recursion (a tool calling itself) | a branch may be seeded with the same tool; call depth = branch depth |
| fan-out (map over items, then reduce) | parallel branches, merged (§9) |
| shared prompt context across tools | entries mounted in the `system` region |
| interactive chat mode | reactive rule-of-life; the human steps the branch from outside |
| agent handoff | subsequent steps bind a different model and instructions |
| credentials fetched before a tool runs | credential entries mounted before the tool's first step |
| daemon tools (long-running servers) | external source with internal state, committing blocks (§4) |
| remote tools imported by URL | an importer model reads a source and mounts tools |
| built-in system tools | peripheral instruments in the hardware inventory (genesis) |
| global tools / global model defaults | system-prompt conventions in genesis |
| input/output filters | interposed steps |

The general claim: a manifest-driven agent runtime is an interpreter loop of
three things — LLM steps, tool dispatch, and context threading. Berry expresses
all three as tape content (steps, the binding convention, views), and is
therefore a strict superset of such runtimes. It additionally expresses what
they cannot: rewriting tool definitions at run time, shared-context calls,
speculative branches of a call in flight, and semantic merges of parallel
attempts.

## 7. I/O: tape-mapped

A CPU does not know what a "device" is; it knows the bus, addresses, and
interrupts. Devices are an OS-level construct. Berry follows the same
discipline: **I/O is tape-mapped**. The outside world interacts with the
machine only through the tape:

- **Input** is an externally initiated step (boundary axiom 2). A keyboard, a
  microphone, a human — all are external actors appending blocks. The
  invariant "the tape grows only through steps" survives, and provenance
  shows the external origin.
- **Output** is reading: an external observer subscribes to a ref and
  materializes its content — renders generative UI, plays audio. The machine
  never "sends" anything; the world watches the tape.

Derived vocabulary (defined terms, not primitives):

- A **port** is a ref opened to the outside — with the right of external write,
  subscription, or both.
- A **device** is a userland construct: description entries (its capabilities,
  like USB descriptors — just data) plus a **driver**, an ordinary model
  translating raw input blocks into meaningful ones.
- A **board** is a branch grown for shared awareness — the classical
  blackboard: many lines watch it, one line accretes it. Its writer is a
  **scribe** — an ordinary driver model owning the ref, the blackboard
  controller dissolved into a model — which serializes concurrent postings
  and curates them. Postings reach readers as window content, never as image
  entries: a board carries foreign text, and foreign text stays inert (§6).
  Readers are granted a board explicitly — awareness is given, never leaked.
- A **screen** is not "where results are printed"; it is a projection of the
  tape — a read model in event-sourcing terms — rendered through generative UI
  protocols. We adopt existing gen-UI work rather than inventing interface
  protocols.

## 8. Boot

Bare hardware is useless until someone burns the ROM. Berry's boot follows the
classical chain precisely.

**The reset vector is the kernel's only hardcoded behavior:** on start, the
machine steps the boot agent. Everything else is tape content.

```
kernel (classical code: Block/Ref/Model/Step)    — the "hardware"
genesis entries on the tape                      — the "BIOS + init"
the first agent grows the system from itself     — the "OS and userland"
```

### Genesis

Be honest: the manifest hardcode does not vanish — it **shrinks into genesis**.
You cannot boot from nothing. The qualitative difference: a framework's
manifest is code outside the machine; genesis is data *on the tape*, so the
first agent can read, fork, and rewrite its own firmware. The von Neumann cycle
closes at the very first step.

Genesis has exactly three parts:

1. **The system prompt** — the machine's conventions: what a tool descriptor
   looks like, which body runs on which processor, how to read the tape, how to
   answer. An ABI, written in prose.
2. **The inventory** — what hardware exists: the peripheral classical
   computer. The exact analog of the device tree that firmware hands to a
   booting kernel. Credentials are not part of the seed: they live in the
   environment the machine's tools run in (values never reach the tape), and
   the machine discovers them itself through the peripheral.
3. **The rule of life** — what to do next: wait for an external step (reactive
   mode, a shell-machine) or run a loop (autonomous mode). The machine's
   "clock" is not a kernel primitive. Today this part is implicit: the seed
   writes no rule-of-life entry, and the port supplies reactive mode — a
   turn whenever unseen input stands on the line. A turn is the machine
   catching up with its line, not a response to one message: the machine
   states what its latest turn saw, wakes carry no identity, and a wake
   over a line already seen is a no-op. An autonomous machine would make
   the rule an explicit genesis line.

**Genesis is idempotent per entry.** An entry is written if its key has never
been mounted — or if every mount of it so far was the kernel's own and the
firmware has since been revised. The kernel may update what only it has
written; whatever the machine has amended about itself is never overwritten.
So a machine born earlier picks up both new genesis entries and revisions to
untouched ones, while keeping its own edits.

### Why the seed can be tiny

A BIOS is dumb, so the classical boot chain is long — megabytes of code before
the system becomes smart. Berry's processor already knows how to program: the
intelligence is in the hardware. The seed is therefore a page of text, not
megabytes — **a system prompt rather than code**: it sets conventions and goals,
not algorithms.

A pleasant consequence of content addressing: **machine identity is the hash
of the genesis it was born from** — the entries as first written onto its
tape. (A derived quantity: the tape determines it, nothing computes it yet.) Idempotent additions picked up later extend the firmware without
changing identity; a machine born from a revised genesis is a different
machine. A tape snapshot carries the whole machine, the way a Smalltalk image
does — "image" itself is reserved for §5; different genesis entries are
different distributions.

### The boot tool table

Two things must not be conflated at start. The machine's **configuration** is
programmed from outside — in the kernel's code and config, for now (the
"hardware part" of the language computer). It is not made of tools: the model
connection (which LLM, through which driver and endpoint), the seed itself, and
the open ports with their admission rules.

The **tool level** — what actually sticks out of the `tools` region the moment
the machine starts — is the six gates, plus the four-tool inventory over the
peripheral computer so the machine can reach the world at all.

| Tool | What it does | Why at boot |
|---|---|---|
| `ref` | Binds a durable name to a block. | Keeping: an artifact handle that outlives the window; a branch when stepped. |
| `read` | Returns block content, or a walk of its history. | Recovering: reach anything on the tape, including the machine's own tools. |
| `mount` | Installs an entry into a region of the image. | Growth: defining tools, revoking them, amending the system prompt. |
| `spawn` | Starts a mounted agent in the background; its reply arrives later as a message. | Delegation without waiting: parallel variants, daemons, long jobs. |
| `put` / `export` | Move raw bytes between the peripheral and the tape. | DMA: files and artifacts persist as tape, not as disk state. |
| `bash` | Runs a command on the peripheral classical computer. | The growth lever: inspect the system, install interpreters, work with files — an entire standard library collapses into this one tool at boot. |

(Invocation itself is not an entry: naming a tool *is* the call, and every entry
above — gates included — is reached that way.)

Note that `bash` is not special to the kernel: it is an ordinary mounted
descriptor with a code body, so the machine can read it, replace it, or revoke
it like anything else.

Everything else is deliberately absent: no file tools, no network tools, no
search, no importers. **The standard library is grown, not shipped.** The boot
agent's predictable first acts are to inspect its peripheral computer and mount
tools over it — and that is the design working, not a gap in it: the machine
writing its own vocabulary is the von Neumann closure exercising itself from
minute one.

## 9. Programming the machine

What day one looks like. The machine boots into the boot agent — named
berry, as the machine is — in reactive mode: a REPL. The boot agent in
reactive mode *is* the machine's shell. The
session is a branch of the tape; the user is an external actor stepping it
through a port.

**Creation is installation.** To create anything is to mount it: a new tool is
a descriptor with a body. Because the descriptor table is image-derived, the
tool is callable in the very next step — there is no install, deploy, or
restart. Running it takes two forms: conversational (ask the agent; it names
the tool, and the machine branches, steps and merges) or direct (the external
model writes the call itself — the analog of typing a shell command).

**Everything creatable is runnable — with one condition.** An LLM emits text;
code is text; so the machine can create everything it can run. Text executes in
exactly two ways: as a prompt (a model runs it) or as code (a peripheral
instrument runs it), and the condition is that the interpreter named by the
body must exist.
Hence a minimality claim: **one LLM plus one shell is a complete inventory** —
through the shell, the machine installs new interpreters on the peripheral
computer, mounts descriptors for them, and thereby extends the class of text it
can execute. (The gates are not counted as inventory — they are part of the
machine itself, like the syscall table of an OS.)

**The ladder of creation**, all available from the first session:

1. prompt tools — descriptor with a natural-language body;
2. code tools — descriptor with a shebang body, run on the peripheral computer;
3. agents — instructions plus a private descriptor table;
4. compositions — descriptors referencing descriptors: chains, fan-out,
   recursion;
5. parts of the machine itself — drivers, view policies, and ultimately a
   rewritten system prompt: mount over it, or branch and reboot from the branch
   — a new distribution of the machine.

**Compilation is prompt-to-code.** On a language computer, compiling a tool
means rewriting its body from prompt to code — crystallizing the center's
intelligence into a peripheral mechanism — and the machine does this itself. The engineering
discipline of the machine: prototype as a prompt, harden into code, verify by
running both on branches and merging the judgment. The gains are the classical
ones: determinism, cacheability, speed.

**Persistence and time travel.** Everything created is tape, so it persists by
construction — there is nothing to save. Reboot re-steps the boot agent over
the same tape. The whole machine can be branched, experimented with, and merged
or discarded; any historical state is re-runnable.

## 10. Concurrency

Branches enable parallel steps on independent lines; merge-as-step reconciles
them. This is a DVCS-like concurrency model: cheap speculative branches,
semantic merges, no shared mutable state anywhere except refs. Within one
machine the kernel adds the mailbox guarantee: the machine's line has one
stepper at a time — turns and job deliveries queue in arrival order,
serialized, never raced (§14).

## 11. Non-goals of the waist

Deliberately **not** in the kernel, because they pass the purity test or belong
to later layers:

- permissions and capability systems (beyond the existence of the admission
  rule);
- schedulers and planning policies;
- tool-call formats and agent frameworks;
- view and compaction policies (the kernel provides only the mechanism);
- UI protocols;
- any specific model provider, model registry, or model API.

The temptation to put "one more small thing" into the waist is the main threat
to this project.

## 12. Prior art

Berry deliberately steals the best parts of:

- **git / IPFS** — content-addressed Merkle DAGs, cheap branches;
- **event sourcing** — the tape as the log, clients as projections;
- **Smalltalk images** — a self-growing environment that is its own state;
- **Lisp** — code is data; Berry's `eval` is the step, and `mount` is the
  boundary that makes it explicit;
- **the Unix/Plan 9 discipline** — "everything is a file" becomes "everything
  is a block"; the shebang becomes the binding;
- **x86 protected mode** — descriptor tables, call gates, the NX bit;
- **the IP narrow waist** — a core small enough to never change;
- **Forth** — boots from a tiny word set and defines its own vocabulary; the
  boot tool table is Berry's core word set;
- **agent scripting frameworks** — composition of prompts and programs as
  equals; Berry keeps the composition and dissolves the manifest.

## 13. What exists

The concept above is implemented; this is where each piece lives.

| Concept | Implementation |
|---|---|
| the block wire format (frozen) | [block.md](block.md); the address in `src/adapters/sha256.ts`, the container in `src/adapters/jsonl-store.ts` |
| the tape, refs, branches | `src/core/tape.ts` — a Merkle DAG in one JSONL file; Branch enforces the first-parent rule, and a named branch's head IS its ref — many handles on one name cannot fork the line |
| the image (regions, projection) | `src/core/image.ts` — folded along the first-parent chain |
| the view (window budget, clipping) | `src/core/view.ts` |
| gates, dispatch, the calling convention, the step loop | `src/core/kernel.ts` — calls branch, run in parallel, and merge back |
| detached calls | the `spawn` gate in `src/core/kernel.ts` — named job branches stepping in the background; replies merge into their `deliver` line: main through the mailbox, waking a turn, or any named line for its observers (§7); jobs die with the process, their branches survive by name |
| genesis: system prompt, inventory | `src/core/genesis.ts` |
| the machine's ports (interfaces) | `src/core/ports.ts` — Model, Peripheral, BlockStore |
| the model driver | `src/adapters/openrouter.ts` — one provider behind the Model port, swappable |
| the peripheral computer | `src/adapters/shell.ts` |
| the port | `src/server.ts` — clients watch the tape and append to it |
| one writer per tape | `src/adapters/lock.ts` — a pid lock beside the tape; every other process goes through the port |
| boundary redaction | the `Redactor` port — applied by the core where foreign text becomes a block, by the port to user input |
| step provenance | the `config/model` entry the kernel writes when the wired model or its parameters change; a block's `by` names its actor (§2) |
| faults | result blocks carrying `fault: true`; a turn that dies leaves a kernel-authored fault report — a `user` block, words addressed to the line's owner — on its line |
| a screen | `app/` — a chat client that is a projection of the tape, with a generative-UI surface ([screen.md](screen.md)) |
| the voice | `src/voice.ts` and `src/adapters/gemini-live.ts` — a live speech device at the port: dialing is the `voice_call` tool (a `#!voice` body in genesis, run by the device bus of `src/adapters/devices.ts`), each call runs on its own line in the callee shape (so displays show it as a screen), utterances commit there, work crosses by merge-messages, frames never reach the tape ([voice.md](voice.md)) |

The core is pure — no platform APIs, effects behind the ports — so it ports to
another language (structs, traits, free functions) without redesign.

Not yet built, in rough order of interest: a `policy` region making the window
programmable from inside the machine — including a start-stable window that
realizes the §3 caching property (today's view slides every step, so provider
prompt caching is not yet realized); admission rules for ports — today's rule
is that anyone reaching the open port may step it; compaction as a step;
job supervision — a job dies with the process while its branch survives by
name, and a supervisor that finds stalled jobs and re-spawns them is policy
above the waist, built from `read` and `spawn`.

## 14. Open questions

1. **Block granularity.** Message/artifact-level blocks to start; are finer
   grains ever needed?
2. **View policy from inside.** If `mount` can change the window policy, a
   model programs its own context. That is desirable — context management
   becomes programmable rather than runtime magic — but needs a discipline
   that keeps agents from stuffing the image.
3. **Admission rule shape.** Stated as existing; its actual form (per-ref ACLs?
   capability entries?) is undecided.
4. **Step scheduling — settled for one machine.** The kernel serializes: the
   machine's line has a single stepper, and turns and job deliveries on it
   queue in arrival order — an actor's mailbox, not optimistic CAS, because
   steps are too expensive to retry and a queue is deterministic and
   auditable. A job's branch has one stepper by construction: its own loop.
   This unblocked the detached call (`spawn`, §6). Still open: the
   multi-process shape — one writer per tape remains law, and cross-machine
   initiation stays with the ports.
5. **The gate table.** Six gates (three for names and the image, the
   put/export DMA pair, spawn for step initiation) plus the call instruction
   is a proposal validated by one implementation; every future candidate must
   pass the gate test — provably impossible to implement as a model.
6. **The system prompt’s text.** The most important page of prose in the
   project, and the one most worth revising as the machine is used: it carries
   the entry convention, the dispatch rule, and the machine's manners.
7. **The prose ABI.** The system prompt is interpreted by the model itself,
   so replacing the model can change the machine's semantics. The waist's
   promise — the top invariant under changes below — is not yet guaranteed by
   anything. How is a system prompt tested against a model?
8. **Secrets.** An append-only tape cannot forget: a credential that lands in
   a block outlives its rotation — and the blob store beside the tape keeps
   raw bytes with the same permanence, unredacted by design. What deletion,
   redaction, or encryption discipline the tape and its blobs need is
   undecided.
9. **Bounding a step.** Every supervision policy needs a mechanism beneath it:
   a step that never completes must be abortable by the kernel, the abort
   recorded as a fault block. Aborts land on the tape today (step budgets,
   kernel-authored fault blocks); timeouts, recursion depth, and cost
   metering are open — but the mechanism belongs to the hardware.
