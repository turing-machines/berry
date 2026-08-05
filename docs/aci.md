# The ACI — the agent-computer interface

The ACI (after SWE-agent, Yang et al. 2024) is the deterministic code
between a stochastic language processor and the machine: projections of
what a step SEES, readers of what a model SAYS, and the language the
machine SPEAKS BACK — acks, faults, envelopes, meters. Agent capability
is won or lost here as much as in the model: the model cannot be fixed
and will always emit noise; the ACI decides whether noise stays a
one-step hiccup or becomes a forty-block cascade. The transcript is the
instrument — every fix starts as a witness on a tape, and every fix ends
as a regression test named after the class it kills.

## The attribution rule

Three layers own every failure:

- **Model** — stochastic: tokenization husks glued to a field, typos in
  hashes, format drift, confabulated diagnoses. Never "fixed"; only
  absorbed.
- **Harness** — deterministic: readers, resolvers, folds, acks, faults,
  budgets, redaction, delivery. Owns every bug by default: if the model
  behaved reasonably *given its inputs*, the defect is here.
- **Soft firmware** — the seed's prose. Amended only when the harness
  already tells the truth and the vocabulary itself was missing at the
  point of use. A prompt edit that compensates for a harness defect is a
  patch smell: fix the reader, not the prompt.

## The subsystem

`core/aci/` is the codec between tape-state and model dialogue. Its
contract waist is `Context`/`StepOutput` (ports.ts): the ACI is
everything that composes a Context and everything that consumes a
StepOutput before the mechanics act on it. In compiler terms: the
pretty-printer, the recovering parser, and the diagnostics engine of one
front end. Four modules, three planes:

| Module | Plane | Hides |
|---|---|---|
| `window.ts`, `focus.ts` | perception | what of the tape becomes visible to a step: the window walk (messages), the focus (data bytes admitted), the freshness law, the quote rule, the clip, the byte budgets, the boundary scrub |
| `readers.ts` | comprehension | how the shapes a model actually emits become the machine's shapes — total, charitable, each reader bought with a tape |
| `protocol.ts` | articulation | the machine's spoken vocabulary: protocol prose, envelopes, marks — composers AND their recognizers side by side |
| `vocabulary.ts` | the manual | how the machine's own gestures are described to a model — the systool declarations, read on every step |

The split line between readers and protocol is authorship: `readers.ts`
parses **model-authored** language (args, grant lists, secret values —
one direction, total); `protocol.ts` owns **machine-authored** language
in both directions — each envelope's recognizer stands beside its
composer (`settles` beside `exitEnvelope`, `secretReference` beside
`redactionMark`), so a spelling and its reader cannot diverge.

## The tiers

Inside core a second wall holds, enforced by `scripts/arch.ts` beside
the layer wall — imports point downward only:

```
mechanics   machine, systools, spawn, runs, delivery, genesis
   ↓        the reactive law and the organs
aci         core/aci/* — the codec
   ↓
semantics   image — the pure interpretation readers every projection
   ↓        shares (fold, resolve, input, closes, unseen)
substrate   block, bytes, fault, tape, ports, budgets
```

An upward edge is the codec reaching into the mechanics it serves — a
knowledge loop by direction, refused type-only or not. The payoff is the
clocks: word revisions (protocol, vocabulary) land without touching
mechanics files; a new model family's priors land in readers and in the
driver's dialect knowledge, nowhere else; the Rust port takes the ACI as
a pure module.

## The atoms

The deterministic floor of the language computer — every state-touch
and every port-crossing is ONE of these, and nothing else in the
machine mutates anything. The boundary is enforced BY TYPE, never by a
naming convention: the record (`Tape.blocks`) and the registers
(`heads`, `names`, `coverage`, `leash`) are readonly to every holder — the owner
mutates through its own private aliases, so an unlawful write refuses
to compile instead of asking a reviewer to notice. Pure projections
(`resolve`, `fold`, `mail`, `window`, `redact`) are combinational —
replayable from the tape at any time; and `completion` is neither
mutation nor projection: it is the TACT — the one expensive cycle,
never issued inside a gesture's microprogram.

| Atom | Owner | Touches |
|---|---|---|
| `append`, `merge` (P2 = the set-time pin) | tape (Line/Tape) | the eternal record |
| `blobs.save`, `blobs.load` | tape (blobs) | content-addressed bytes |
| `setHead`, `dropHead`, `setCoverage`, `setLeash`, `dropLeash` | tape (registers) | the three per-line registers — position, coverage, leash; a head is laid only at a line's opening and moves only by its line's own advance |
| `wake`, `pulse`, `arm`, `calm`, `abort` | machine + attention | who earns the next tact — judgments in the machine, mechanics in attention |
| `open/write/kill` (pipe), `load`, `store`, secrets, `defer` | the ports | the world beyond the crystal — the pins keep their port names at the boundary |

The model never sees an atom. Its whole surface is TWO gestures — SAY
(a reply; empty ends the turn; bare sys_kill is the sayable empty) and
CALL (the table: systool microprograms and userland alike) — plus the
flags it reads back: the window, acks, faults, envelopes, meters. A
fused gesture (spawn, kill) is lawful exactly where decomposition opens
a race or loses provenance — the birth and the death are transactions,
proven by the tapes that raced them.

## The urgency ladder

Interruption is a DEPTH, and each depth is a privilege a source has
earned (every rung bought with a tape). The mechanics — mailbox order,
backoff timers, pulse subscriptions, abort handles — live in
attention.ts; each rung's JUDGMENT lives with the reader that owns its
state:

| Rung | What yields | Who may | Judged by |
|---|---|---|---|
| queue (wake) | nothing — the knock schedules a catch-up turn | anything: the world, a line, the clock, a port | the mail reader (machine) |
| cut (pulse) | a running peripheral wait | OUTSIDE input only — the machine's own deliveries are mail, never urgency: it does not interrupt itself | the one urgency reader (turn engine) |
| stale (at landing) | the step's fruit — nothing of a stale step lands or runs | outside input; the completion in flight is never shot down | freshness at landing (turn engine) |
| abort | the in-flight completion | the operator alone — the hand on the glass | nobody: the hand is the law |

A new interruption source is CLASSIFIED into a rung, never mechanized
beside the ladder.

## Trajectory and line

One word used to carry two concepts; the split names each exactly, and
both are CODE entities. A **trajectory** is the walked path — blocks as
its waypoints, B1→…→Bn, forking at a call site, converging at a merge,
eternal on the tape: what a name answers with when it answers its
biography. Its one reader is `tape.trajectory(from)` — the first-parent
walk, newest first. A **line** is the LIVE end of a trajectory — the
class `Line` (tape.ts): the head plus the pen that advances it, with
coverage and leash beside it in the registers — the thing attention steps,
the thing words land on, the thing that closes. Registers hold lines
(only the living need registers); the tape holds trajectories. A death
closes the line — the trajectory remains forever, and a respawn is a
new line forking from the old trajectory's site (`fork` is the lawful
verb: a trajectory branches): the name's next incarnation. Model-facing
texts speak of lines because they always address the living side; docs
and code say trajectory wherever the record, not the channel, is meant
— "branch" survives only as the fork sense, never as an entity's name.

## What stays with the mechanics — deliberately

The per-gesture acks and faults live INSIDE the gestures (systools.ts,
spawn.ts, runs.ts): an ack is the gesture's return value, interpolating
its state — state lives with its transitions, and extracting every
model-facing string would cut through an organ, not at a joint. The line
is: vocabulary shared by two or more writers, or revised on the word
clock alone, moves into `aci/`; teaching born and dying with one gesture
stays at the gesture. Likewise the mail reader (`mailOf`), the ratify
judgment, and the birth-certificate readers (`bornTo`, `deliverAt`) are
the reactive law and the birth organ — mechanics, not codec.

## The adapter halves

The ACI is provider-independent only in core. Its per-family half lives
in the drivers, joined at the ports waist:

- **The model driver** (e.g. adapters/openrouter.ts) renders the neutral
  Context into a wire dialect the way a chat template does, lifts
  whatever schema shape an author wrote, and refuses completions the
  provider PROVABLY mangled — a finish reason claiming a tool call that
  never arrived, a family's native tool markup leaked into content.
  GLITCH and TUNING are per-family knowledge and grow registry-style, as
  tapes meet new families — never in core.
- **The peripheral** states its own dialect (`Pipe.how` — one line on
  how args were delivered), quoted by birth acks and died faults alike:
  the corpse never teaches what the opening already said.

## The laws (each bought with a tape)

- **Readers are total and charitable; writers are strict only where
  damage is permanent.** Read every shape the model's priors produce;
  refuse at the boundary where a wrong write is forever.
- **Never mask a defect with an empty success.** Worst answer < fault <
  charitable read, in that order.
- **A fault teaches at the point of failure**: the violated concept, the
  mending act, and the call's WORLD — which text ran, how the args
  arrived. N identical faults in a row mean the fault text doesn't
  teach.
- **The ack states what the system will see**, not what the caller
  hopes: it is a stateless model's only memory of its own act.
- **Evidence over placeholders.** A redaction mark counts the chars it
  scrubbed — proof a live value flowed; a bare "redacted" reads as
  absence and solicits the second leak. Never mint false evidence.
- **State the invisible state.** Between turns a line WAITS; budgets
  count down visibly near the wall; liveness is stated wherever the
  model looks.
- **A reference is never a value.** Models copy what they see; every
  value input recognizes projections of the system's own output.
- **One mechanism per concept.** Two paths for one idea make the weaker
  path a workaround generator.
- **Meter repetition; coalesce zero-information.** An identical
  consecutive chunk is a count, not a re-delivery.

## Enforcement

The wall: `npm run arch` fails any upward edge. The pins
(tests/hygiene.ts): JSON.parse lives in `aci/readers.ts` alone — model
text parses through the charitable readers or not at all; the
`[process …]` envelope composes in `aci/protocol.ts` alone — one voice,
one recognizer. And the loop: every tape-bought fix lands as a reader
made total, a projection stating a hidden fact, or a vocabulary
revision — pinned by a witness named for the class it kills, proven
against the live tape that exposed it, with zero migration.
