# The Harness Canon

*What an agent harness should be. Principles, not implementation.*

Today's harnesses are chat loops with tools bolted on: a manifest declares
what the agent may call, a context window stands in for memory, and every
new capability ships as somebody's release. The agent forgets, the frame
rusts, and nothing that happens inside can be proven to have happened.

We hold that a harness should not be a frame around a model. It should be a
**computer whose processor is a model** — with memory, a boot sequence,
screens, and the ability to program itself. Everything below follows from
taking that sentence literally.

## Memory is a tape, not a context window

Nothing is ever lost. Everything the machine says, does, or sees is a block
on an append-only, content-addressed tape — forever, addressed by hash. The
context window is merely a projection of the tape, the way RAM is a
projection of disk. A harness that forgets is not an assistant; it is an
amnesiac with a notepad.

## Everything that exists is a block; everything that acts is a model

Two nouns suffice. Messages, tools, skills, interfaces, images — blocks.
Everything that acts — a model, at the center; programs and scripts are
instruments of the periphery, operated, never acting. "Tool" is a role, not
a kind: the same model is an agent in one step and a tool in the next. There
is no privileged center among models and no manifest — what a step may call
is data on the tape, resolved at run time.

## Capabilities are grown, not shipped

The machine boots from a seed — one page of system prompt, one peripheral —
and builds everything else itself: its tools, its agents, its skills, its
vocabulary. Installation is a mount, effective on the very next step. No
release train, no plugin store, no restart. When a standard emerges in the
world, the machine adopts it by writing tape, not by waiting for a vendor.

## Knowledge lives at its level

The kernel knows mechanisms. The system prompt teaches the machine its own
physics — and nothing else. Skills carry craft. The model brings judgment.
Nobody writes 3D rendering advice into a boot loader; a harness that stuffs
application knowledge into its system prompt is a boot loader with 3D advice
in it. When every piece of knowledge has exactly one home, every failure has
exactly one fix — at its own level, never leaking into the others.

## The interface is content, not ceremony

A page shows because it is a page. The machine draws by producing an
interface, not by performing a naming ritual around it — and whole classes
of sequencing errors become impossible to express, rather than caught.
Displays render what they can; a terminal shows text, a browser shows
WebGL, and neither is wrong.

## Screens are projections; the client is a compositor

Every line of the tape has a screen: its transcript by default, its drawn
face when it draws. The client arranges projections — it holds no state of
its own and can be rewritten entirely without touching the machine. Devices
announce their capabilities on the tape, so the machine never guesses what
its screens can render.

## The processor is below the waist

The machine is defined by a thin waist of primitives that never change,
while models and providers change freely beneath it. Swapping the model is
one variable — the tape, the skills, the identity all survive. A harness
married to one model is a peripheral of that model, not a computer.

## Everything has provenance

Every step records which model acted, on what input, with what parameters.
Work arrives as a verifiable DAG, not as output from a black box: any
result can be traced to the steps that produced it, any historical state
can be re-run, any machine can be forked at any moment of its life. Trust
is a property of the substrate, not a promise in the terms of service.

## Bug classes die by construction

When something breaks, the fix removes the possibility, not the instance:
make the illegal state unrepresentable, put the invariant in the substrate,
let content declare itself. A harness patched failure by failure converges
on fragility; a harness corrected principle by principle converges on
simplicity.

## The waist stays thin

Every feature wants into the core, and the core's only defense is a test:
can this be expressed as content on the tape? If yes, it does not belong in
the kernel. The temptation to add one more small thing to the waist is the
main threat to any system built this way — resisting it is the discipline
that keeps the machine alive for decades instead of seasons.

---

A machine built on this canon can be watched being born: its first block is
its system prompt, its history is its documentation, and everything it has
ever learned is a block you can point to. That is what a harness should be
— not a frame around a model, but a computer the model inhabits.
