# CANON — the addressable law of this machine

Norms the code is held to. Each has a number; comments cite `CANON §N`
instead of restating the rule — doctrine with an address can be found
and disputed, doctrine in prose can only be vaguely remembered. The
canon stays proportional to the lab it governs.

## §1 — Dependency direction, domain folders, one public surface

`core/` is the machine's tool set: pure mechanism — no network, no
filesystem, no environment, no imports outside `core/`. `adapters/`
speak to vendors and the host and may import `core/`. `machine/` is
the machine assembled over `core/` — its hardware (the model, the
embedder, the computer, the store) arrives INJECTED, never imported.
`cmd/` are composition roots and the only place wiring happens.

The layout is one folder per DOMAIN, and the folder's `index.ts` barrel
is its whole public surface — cross-domain imports go through barrels
only (a concrete-file import from outside the folder bypasses the
surface and is a violation); imports inside one folder go to concrete
files (a barrel importing through itself is a cycle). Adapters are one
folder per adapter, named `<port>-<vendor>` (`model-*` share the
`model/` router — the wire dialect has one home). The package `exports`
map republishes exactly the barrels: what an embedder of this platform
can import IS the structure, no private path survives packaging.

The rule is grep-enforceable and MUST hold at every commit:

```bash
grep -rE "from '[./]*(adapters|machine|cmd)/" core/          # empty
grep -rE "from '[./]*(machine|cmd)/" adapters/               # empty
grep -rE "from '\.\./[a-z-]+/(?!index\.ts)[a-z-]+\.ts'" -P core/ machine/ adapters/ | grep -v '/index.ts' # empty: surfaces, not files
```

## §2 — Write-back compaction (the memory-hierarchy invariant)

An episode MUST NOT leave the context until its projection is accepted:
non-empty seed, honest stop — a projection the burst budget CUT is no
more accepted than an empty one, and both are retried once, never
tolerated. Eviction without write-back is silent, irreversible loss —
the one failure a memory hierarchy may never commit. What survives a
failed retry is decided by §5, never by hope: an empty projection lands
NO seed at all (§6 — the machine writes no words in the model's role),
a still-cut one lands what the model wrote, and either way the loss is
SAID where the model can act on it — the crossing note names the
episode it condensed and what went wrong (empty, cut, or dropped
values), riding the next bare world line as an ephemeral rider (§6).
The WAL guards the data regardless (§8): the episode stays readable
whole and recall reaches it — what a failed projection loses is notes,
never bytes.
(Held: machine/compacting.ts — retry on empty and on cut, the honest
stop read off the projection burst itself, a cut seed never entering
the realisation table; machine/pin.ts crossingNote — the note queue is
bounded and crosses power-off on the PARK record. The seed-loss
detector compares exact digit-bearing values only — partial BY DESIGN
and said so in its own comment: a pure-name fact is invisible to it,
so its alarm is a scent, never coverage. The episode number in a note
is WHEN, never an address — recall stays meaning-addressed.)

## §3 — The eval measures production, 1:1

The eval sets NO model or policy parameter — `BURST_BUDGET`,
`TEMPERATURE`, `COMPACT_THRESHOLD`, `CONTEXT_WINDOW` are production's own
defaults, read by the modules themselves. An overridden parameter
measures a machine nobody ships. Scenario dimensions (corpus, filler
count, the world-sized burst fuse) are the eval's to own; qualities of
the machine are not. A prompt or parameter change the eval seems to
need is a production finding, and a corpus a prompt was tuned against
stops being a test.

## §4 — Prompt identities are versioned; a compaction is a declared derivation

A prompt that shapes durable artifacts (PROJECTION, INIT) is an
identity: editing its text without bumping its version silently mixes
two machines in one table of results. Runs record the version; two
numbers compare only under the same one. And the compaction's full key is
DECLARED before its burst — the span's coordinates, the skill's
identity, the model, and the SYSTEM the projection runs under (its
digest) — so replay is a lookup, not a hope: a key already paid returns
its seed without a burst, across the power boundary too, and two
different worlds never adopt one seed — the span's content digest reads
the WHOLE messages, tool traffic included, never prose alone.
(Held: every boot-volume record carries its ledger in its own head —
`metadata.identity` in boot/<name>.md, bump on ANY edit of the file —
and the bump is a MECHANISM, not a discipline: test/boot-identity.test.ts
pins each shipped identity to its body's digest, so an edit without a
bump reddens at commit. The identity journaled is the RUNNING text's
own: a mounted volume's compact speaks its own head's ledger, and a
head that declares none is identified by its content digest — a digest
cannot be forgotten to bump (machine/compacting.ts skillId). The
registry's version counts runtime rebinds, a different axis, and a
rebound skill keys as `compact@vN`. The EPISODE record carries
skill+model+system beside its seqs — the journal row IS the realisation
row; restore rebuilds the map (only from a head that IS a seed, and
never from a cut one — §2); eval records carry both identities and the
report groups by them. Honest scope: a span rarely re-compacts today —
the row becomes load-bearing when seeds re-condense.)

## §5 — No silent loss, anywhere

Whatever is dropped is counted and said: a truncation reports what it
cut, a failed projection reports what it lost, a skipped condition says
why. Silence that reads as coverage is the lie this repo exists to
measure — the eval's own reporting is held to the same law as the
machine it grades.

## §6 — One author of M; the render may carry more

The context has one author-set, and every member is NAMED: the world's
lines — bare from the operator, or a letter (a user-tagged
message the machine lands with the sender's words verbatim and the
provenance as META, machine/crossing.ts: the model authors only
assistant messages, so a letter is as unforgeable in an answer as the
operator's own line); the model's bursts; the drivers' tool results.
Nothing in M ever wears the assistant tag but the model's own bursts
and the seed — a machine-fabricated assistant line breeds a mimicry
cascade (the model reproduces the fabricated format as answers,
observed live as poll storms when letters wore fabricated tool_use).
Harness-supplied
material — the projection
instruction, the pin fold's memory rider, the letter's provenance
header (crossing.ts dressLetters — deterministic from the letter's own
meta, rendered at both wire seams) — travels in the REQUEST only,
ephemeral, and never lands on the log. Injecting it into M would make
two authors of the machine's state; riding the render keeps the state
single-authored while the model still sees what the harness knows.
(Held: machine/compact.ts — the projection as an ephemeral block;
machine/pin.ts — the incoming line queries memory, the hit rides
one message from the end so the cache prefix survives. Riders are
USER-tagged — the transport canon (tool results, the recovery note):
machine-authored protocol data the model reads, never words in its own
mouth. The same disease has a swap-seam
form — machine prose stitched into the model's own notes: notes
accumulate suffixes and the model adopts the register — so the seed
lands PURE (machine/compacting.ts). Provenance is META on the message
(§8); what the machine must say about a crossing — seed-loss, an empty
projection — rides the crossing note, a USER-tagged ephemeral rider
like its siblings (machine/pin.ts crossingNote), and an empty seed
lands NO message at all. The sentry reads the dangerous boundary
wherever it forms — the operator's bare line or a letter: a
resident's relay is outside bytes exactly as the operator's line is,
and the injection surface more often — machine/pin.ts arrival reads
the whole trailing run.)

## §7 — The machine answers for its own state

What the machine's past holds is a machine question, never a judgment
call: the context is visible, memory is searchable, the registry is
listable — and every search the machine runs REPORTS its outcome where
the asker can see it: hit, miss, or unsearchable. A silent miss is the
load-bearing failure: it leaves a vacuum exactly where the question is,
and priors fill vacuums with confident confabulation. Pleading is not
a mechanism. The machine adjudicates presence; the model phrases the
answer.
(Held: machine/pin.ts — all three outcomes ride the request;
core/recall.ts — an empty memory and a cut query already name
themselves; machine/door-computer.ts — a resident tool's input is
conformed to its DECLARED schema before dispatch (core/schema): a
provable mismatch refuses at the door, named at its exact path,
without the round-trip — and the reflex is fail-open, never stricter
than the server it fronts. Reading precedes judging: an unambiguous
scalar in the wrong JSON dress ("6" for a number) coerces toward the
declared type at the dispatch boundary (lossless, deterministic, the
rehydrate precedent — M keeps the model's words verbatim), so only
REAL mismatches ever refuse; §5 is this law's general form.)

## §8 — The trajectory is primary

Every message journals the moment it enters any context, at the
trajectory coordinate it was born with (MESSAGE — the WAL). Contexts,
memory and the registry are VIEWS over the journal: a compaction is a cursor
advance (EPISODE names its segment and the window it leaves standing),
a birth is a record (SPAWN), focus is a record (FOCUS), a shutdown
parks coordinates, never copies (PARK). The crash-loss window shrinks
from "the stretch since the last compaction" to the appends still in
flight — the fsync boundary every store lives with — PLUS what the
world already handed the machine that no context accepted yet: the
port's RX and the mailboxes are volatile queues by design (the
writers' territory, not machine state), so a line taken but not yet
landed during an uncuttable dispatch dies with a crash. Said here
because it is wider than the fsync window and a doc that names only
fsync lies by omission (§5); shutdown drains both queues onto the log
and flushes before the process may exit (machine.ts), so the window
is a real crash, never a close. A crash-cut run resumes mid-stretch. At the data plane §2 becomes structural: eviction cannot
lose what was durable before the compaction was even conceived — the WAL
guards the data, the §2 retry guards the notes. Old-dialect archives
(EPISODE/PARK carrying messages verbatim) replay forever.
(Held: core/store.ts — the dialect; core/messages.ts — the write tap;
machine/ — birth, compaction and park as cursors (machine.ts, compacting.ts), restore as one
replay into one trajectory table.)

The law extends to the machine's own META-FACTS: what a message IS
(the burst's `stop`, a seed's `note`), WHICH MODEL spoke it (the
burst's `model` on its MESSAGE record — the prior plane's resolver
identity, §15: unknowable downstream once the hardware is swapped),
what a birth IS (SPAWN `by`, `background`), what a delivery WAS (PARK
`answered`), who retracted or stopped (RETRACT `by`, the tombstone's
`by`), and the exact block a bind spoke through (BIND `use`) are
journal facts, stamped in structure at the one moment they are known —
never re-derived downstream from prose, a driver-local variable, or an
in-memory field that dies at power-off. Re-deriving a fact downstream breeds a
compensation cluster: classifiers over prose, walls over aliasing,
volatile bits that resurrect wrong after power-off, orphans that
forget whom they owe, counters that collide across the boundary.
§10 holds throughout: every field is growth, absence reads as the old
meaning, old archives replay forever.

And the law is total at the READ side too — by construction: every
bound coordinate's message is held in the machine's carrier table from
the moment of the bind (ctx.bind — pointer, journal row and carrier as
ONE act) and refilled at replay from the journal's own MESSAGE rows, so
resolution is a single lookup and a bound coordinate that no view
claims — a crash cut the journal's tail between a window's move and
the EPISODE cursor that would have claimed the departed stretch —
resolves like any other (the crash-orphans are still counted on the
restore glass, §5). "The body was lost with its carrier" is said only
of a WAL that truly lost it; over an intact journal, everything logged
RESOLVES — the converse of "only logged text executes". The same law
covers the CONTENT plane: a text bound by content address (an acquired
volume's record — identity follows authorship: the model's text is an
act, the world's text is content) holds its body in the machine's
content carrier from the moment of the bind and refills at replay from
the blob plane, so resolve stays one synchronous lookup on the hot
paths and the boot sweep names a content head the archive no longer
holds (machine.ts #blobTexts; restore's refill and sweep).

## §9 — The core is written for the port to Rust

The platform's core will be rewritten in Rust; every line written today
either shortens that port or lengthens it. Hence, in `core/`:

- **A port is a future trait**: the contract exists as an artifact —
  a `port.ts` typedef (the trait's crib), a conformance suite (its
  law), a reference implementation (its proof). An adapter earns its
  name by passing the suite. (Held: core/store/port.ts +
  test/store-conformance.ts; core/computer/computer.ts +
  test/computer-conformance.ts — host and docker both pass;
  core/model/port.ts; core/embed/port.ts + test/embed-conformance.ts —
  the trigram reference and the http adapter's stub form both pass.
  Naming: a `port.ts` file is a trait's crib; `core/port` — the Port
  class — is floor 3's carrier, the machine's boundary with the world.
  Two senses, one word, never in one file.)
- **Errors are values**: a fallible seam returns `Result` (core/std/
  result.ts — the shape that transliterates to Result<T, E>); `throw`
  is reserved for invariant violations, Rust's panic discipline. New
  seams comply at birth; existing seams convert opportunistically.
- **No JS-isms in core**: no dynamic property bags where a struct is
  meant, no prototype tricks, no ambient time or env (already law),
  undefined-vs-null never carries meaning (an absent field is absent —
  canonical.ts enforces it at the key layer). Closures may hold state
  only where a Rust struct with private fields reads the same.
- **std is the correspondence layer**: canonical → serde's canon,
  result → Result, bytes (when it comes) → no Buffer. Anything core
  needs beyond the language belongs there, once.

## §10 — The archive is forever

A journal written by ANY released version replays in every later one —
and "released" is DEFINED, not felt: a dialect is released the moment
its bytes can exist outside this working tree (a tagged build, a
deployed fleet, any operator's archive — the repo's own single-commit
form releases nothing by itself), and the release act IS pinning the
dialect's eternity fixture; a writer whose dialect has no fixture must
not ship. The record dialect only grows: new kinds may appear, new fields may
appear, and a reader never requires a field the writer did not have —
absence reads as the old meaning, not as an error. Retiring a kind or
repurposing a field is forbidden; the wire names of archived calls
(a tool_use block's `bind`) dereference forever even after the tool set
renames the door. The proof is executable: the eternity fixtures —
byte-pinned journals, ONE PER RETIRED DIALECT — must restore green in
every future release (test/archive-eternity.test.ts), and each fixture
closes with the resolution sweep: every listed head dereferences, no
dangling over an intact archive. A dialect change that reddens a
fixture does not ship, it grows a reader instead — and RETIRING A
WRITER WITHOUT PINNING ITS BYTES IS THE FAILURE THIS RULE EXISTS FOR:
a parser deleted with its writer reddens nothing, and production heads
dangle over a WAL that holds every byte. The boot resolution sweep
(machine/restore.ts) is the law's runtime half: heads that do not
dereference are counted and NAMED in the restore event, at the
boundary, not discovered in a view days later (§5).
(Held: restore reads every EPISODE and PARK dialect, bindBody speaks
the dead wire names AND the prose-carrier edit dialect, noteOf
classifies suffix seeds, the ledger accounts old rows as data.)

"Forever" is the READER's promise, and two senses must not be conflated.
(1) DIALECT eternity — old bytes replay in every later reader — is this
section's law: a compatibility contract, enforced by the eternity fixture.
(2) CONTENT permanence — that what was committed can never be un-said — is
NOT a law of this machine, and treating it as one would build a false
dichotomy into the foundation. The trajectory is append-only by the
DISCIPLINE of the store interface (append + replay, no edit), not by
physics; the only irreducible constraint is causal COST — an output was
computed from its inputs, so changing an earlier record would invalidate
everything derived from it (the KV-cache prefix, every projection). Append
sits at the zero-recompute frontier and is therefore free; that, not
metaphysics, is why the machine sits on it — appending keeps the cache
coherent and audit == execution. So change is not forbidden, it is
EXPRESSED as growth: every mutation is a new record plus a moved cursor,
and these are the machine's whole mutation surface —
  • registry version / tombstone   (record, edit, retire) — the name plane
  • memory retraction               (recall retract/restore) — the episode
    leaves search, the index AND the derivation caches (its seed neither
    replays nor adopts while retracted — a poisoned span never pays
    cost zero; restore returns all three), its bodies stay, find(seq)
    still resolves
  • compaction                      (the context re-projected onto a seed)
The one TRUE removal — bytes destroyed, not merely un-referenced — is a
single deliberate door, the operator's shred (adapters/store-shred,
cmd/retain.ts), which pays the recompute/erasure cost for a legal or
safety benefit. The journal only ever grows; the past is re-VIEWED, never
rewritten in place; "immutable" names a cost frontier the machine chooses
to sit on, not a wall it cannot cross. Any NEW mutation must join this set
— append + cursor — or explicitly own the cache and audit cost it spends.

## §11 — The boundary law: machine, software-on-machine, world

Three zones, and a decidable test for each. A thing belongs to the
MACHINE (mechanism, below the tool set) iff at least one holds:

1. **It must hold when the model is wrong or adversarial** — walls:
   budgets, the sandbox, timeouts, auth, retention. A wall implemented
   as a prompt is not a wall; trust is never self-granted.
2. **It is the truth about the past** — the journal, cursors,
   addresses, meters, identity ledgers (§4), the seed-loss detector.
   Measurement may not belong to the measured: self-graded evidence
   is the self-reinforcement class the mimicry cascade names (§6).
3. **It is the physics of the context** — compaction, pins, mail delivery,
   focus, preemption. The model cannot rewrite the window it executes
   from; something outside must hold the pointer.
4. **It must survive the model's absence or replacement** — restore,
   resurrection, portability. Model-authored code cannot boot the
   machine it is recorded on.

Everything that passes none of the four is SOFTWARE ON THE MACHINE,
and the model is its legitimate author: tools (record + `#!`), agents
(recorded prompts + spawn), skills, pipelines (post), review and
maintenance loops (scheduled intents). A capability built harness-side
that fails all four tests is a defect of placement and gets cut whole:
what the machine can author with its own doors is never pulled into
the world. The machine is a PC and its OS in one — the doors suffice
to author reviewers, judges and their loops; the world keeps only the
wire, the walls and the archive. Measurement that may not belong to
the measured lives where measurement always lived: in the eval,
outside the product.

The third zone is the WORLD's furniture — the operator planes (server,
tasks, scheduler doors). The test is the principal: an actor acting on
behalf of the world or the operator cannot live on the machine, because
on the machine there is one author, the model (§6). Doors, operator
budgets and operator schedules face the machine from outside; they are
neither its mechanism nor its software.

Why the law exists at all: the processor analogy is porous — for an
LLM, tools and data are ONE TAPE, the context is readable by
the program it runs, and the world's text is indistinguishable from a
command. Half of this canon (§5, §6, §7, the riders, the detectors) is
the immune system that porousness demands. The boundary law is what
keeps the immune system from being prompt-planned away: mechanism is
what stays true when the text lies.

## §12 — The loop law: grounded by the world, or held by contract

Duration and unattendedness are not the risk axis. An agent woken by
the clock with the world or the computer in its loop is a daemon and
may run for years — legal by construction, owing this paragraph
nothing. The risk is a topology: a stretch fed by nothing outside M,
whose yield lands in memory and returns through the pin — output
re-entering its own future input with no referee between. Loops of
that class are the compaction class, not the daemon class. A PC's
internal-only loops (the collector, the defragmenter) survive years
because they preserve semantics by contract, and a deterministic
program lets the contract be debugged once; a stochastic author does
not, so here a contract is held by mechanism — compaction's own is
data-plane only, zero illocutionary force (§6).

Two norms follow. FIRST: whether a stretch was grounded is a machine
question (§7), decided from journal structure, never from prose or
the model's say-so. The world's lines and the computer's results are
journal facts already (§8); a stretch between two yields containing
neither is internal-only, and any view can compute that without
asking the model. SECOND: internal-only yield keeps its pedigree
wherever it lands — a seed, an episode, a recorded body — in
structure, stamped at the moment it is known (§8), never re-derived
downstream; a conclusion must not outrank the verbatim past by
dissolving its derivation into prose. Serving surfaces say what they
serve (§7's outcomes extend: a pin or recall hit NAMES its grounding
class), and the channel to watch is derived-on-derived — reflection
consuming prior reflections' yield rather than the verbatim past:
generations under irreversible loss, the compounding case. Policy
above this floor — how much derivation to tolerate, what to retract —
belongs to curators, software ON the machine (GOAL, §11); the
machine's half is only that the class is always visible and free to
compute. What this law is NOT: a wall against standing autonomy —
schedules, daemons and parked agents are the machine's normal forms,
untouched.

Honest scope: no reflection mode is built today — an idle machine
parks on the port — so the law binds the feature at birth. Nothing is
owed now except what already holds: letters and the computer's
results stay journal-visible (§8), and old archives replay under §10
— absence of any future stamp reads as the old meaning, a world that
was actually there.

## §13 — The machine's texts are artifacts, not source

No prompt, skill or tool text lives in code. Every text the machine
wakes holding — the boot system prompt, the compaction projection, the
shipped skills, the shipped tools — is a record FILE in the boot
volume: `boot/<name>.md`, a frontmatter head over a body, the one
record dialect. At power-on the volume is read (machine/boot.ts) and
every name binds before the trajectory (seq null); a composition root
may mount a different volume (`BOOT=<dir>`, MachineDeps.boot), and
`init` and `compact` — the two load-bearing texts — fall back to the
shipped file when a mounted volume omits them.

A folder of record files is the registry's FILE FORM: the boot volume
projects it inward (files -> bindings) exactly as a mounted call
projects records outward (bindings -> mnt/ files). The file is the
record VERBATIM — the head rides with the body (a head declaring an
inputSchema is what stands a tool on the wire), and execution strips
it at the door as everywhere (afterHead). Identity rides each file's
own head (`metadata.identity`, §4).

The law is grep-enforceable: a multi-line prompt literal in machine/
or core/ is a violation — the text belongs in boot/, the code keeps
only mechanics.

## §14 — The tree is the unit of adoption

The world ships capability as TREES — a repository, a skill folder, a
package: files that name each other by relative path. A tree adopted
into the machine lands WHOLE and VERBATIM: acquire reads every listed
file off the computer, lands each on the content plane, and binds ONE
name over a machine-written MANIFEST — the tree object, in text: one
line per member (content address, media type, relative path;
core/registry treeManifest/treeOf — build and parse in one home, and
tree-ness is READ off the content like #! is, never declared on a
binding).

Names are VIEWS over the tree, never its transformation:
`lookup("volume/path")` reads a member; `exec(mount: ["volume"])`
materializes the tree at mnt/volume/ with siblings intact (a #! member
lands executable — dispatch-by-content at the file plane); and
`record(name, ref)` PROMOTES a member onto the name plane when
something must stand as a name — a skill worn in a kit, a prompt
spawned under — a deliberate act, never a side effect of installing.

The record-file dialect (§13) is for texts the MACHINE authors — the
boot volume, an export. Forcing it on adopted trees was flattening: a
transformation at every install (renames, head surgery, sibling links
cut), and every class of install failure was that transformation's
friction. Adoption replaces transformation: upstream files keep their
names, their heads, their neighbours; an update is a new manifest over
a fresh pull, the diff is manifest to manifest; a local change is a
promotion, never a rewrite of the adopted bytes. The disk is a CACHE
of materialized trees; the archive is their home — a tree survives
any reset and re-materializes anywhere the archive reaches.

## §15 — The learned planes: a resolver is hardware, its identity is a journal fact

The machine's addresses live on planes, and each plane has a RESOLVER.
The positional plane's resolver is trivial and never changes — which is
why §8 and §10 sufficed to make it eternal. Two planes resolve through
LEARNED hardware: the MEANING plane (memory addresses are one
embedder's vectors) and the PRIOR plane (wire names land in the model's
trained weights — the preloaded structure of docs/CONCEPT.md §2).
Learned resolvers are rented and WILL be swapped — MODEL is a knob, not
a marriage; embedders version — so the value the machine compounds on
these planes needs a law for the swap, not a hope:

1. **The resolver's identity is stamped at every act it shapes.**
   EPISODE, ADDRESS and SUBSCRIBE carry `embedder`; every burst's
   MESSAGE and its EPISODE carry `model` (§8). Stamped at the moment it
   is known, never re-derived, never assumed current.
2. **A foreign space degrades, never lies.** Vectors resolved under a
   different embedder id never serve: they null to "committed
   unaddressed" — visible on the glass, readable in full — and the
   repair pass re-addresses them in today's space at the first proven
   contact (core/store sameSpace; machine/compacting.ts repair). A
   record with NO stamp is a LEGACY space, not the current one:
   unproven provenance reads as foreign — the trust axis's fail-closed
   rule, applied at the address plane. What a swap must PRESERVE is
   the ask, never the vector: eternity on the meaning plane means that
   after degrade-and-repair, a pinned ask answers the episode it
   answered in the home space — the executable criterion, held as a
   fixture, deliberately not vector equality (spaces are incompatible
   by definition) and not ranking preservation (unverifiable over a
   resolver the machine rents).
3. **The mass never depends on a resolver to EXIST.** Restore replays
   the whole archive with no model and no embedder mounted; what a swap
   costs is re-addressing (the repair pass pays it) and re-derivation
   (a new model's compactions key separately, §4) — never data, never
   names, never the trajectory.
4. **Names serve the current resolver; mechanism never leans on them.**
   Wire names are chosen for today's decoder priors (the naming
   heuristic, machine/doors.ts) — a name whose prior a future model
   lost costs extra bursts, not correctness: the dispatch table, not
   the prior, decides what runs, and the refusal names the cure (§7).

(Held: sameSpace fails closed on unstamped records; restore degrades
foreign vectors loudly and repair re-addresses them; the eternity
fixtures restore under stub hardware — the model-absence proof runs at
every commit; the burst stamps `model`, the WAL keeps it; the
meaning-plane fixture pins the swap whole — degrade named per row,
fail-closed serving nothing, repair's amendment surviving the power
boundary, every pinned ask answering its home-space episode, and the
counterfactual it refuses: a foreign vector served as current answers
the wrong episode at full confidence (test/archive-eternity.test.ts).)

## §16 — The cause and the cure: a door's word has a mortal half

Every text a door answers with splits by SOURCE, and the source decides
its lifetime:

- The **cause** is eternal because its source is irreplaceable — the
  act that happened (a refusal, a drop, a kill), the machine's own
  measurement (a kit read, a version bound, a lease granted, a
  provenance stamp), or the operator's will. No model, however strong,
  can substitute for the only witness. A cause rides every answer
  unconditionally: the bare machine must stay honest on causes alone
  (§5 holds with every cure stripped).
- The **cure** is mortal because its source is replaceable — a recipe,
  a redirect, a worked spelling, a lesson: knowledge a stronger model
  regrows on its own. A cure exists only paired with the WEAKNESS it
  compensates, named in present tense at its site (the forcing-fact
  discipline, machine/doors.ts), and it dies by deletion when no
  deployed model still shows that weakness — the cd sermon's death is
  the precedent.

The join is ONE function (machine/door.ts cure) and the registry of
mortal texts is derived, never restated: `rg 'cure\('` lists every
cure the machine can speak. CURES (policy) strips them machine-wide —
the erosion experiment's dial and the operator's disarm; the erosion
matrix is {model tier} x {CURES on/off} over the eval suite, floored
on pass rate and measured in tokens-to-green, standing cure mass, and
friction (refused/unbound/retry events per task).

Two acts, never confused: an eval KILLS a text already classified
mortal (the strong column stays green without it); an eval never
RECLASSIFIES an eternal text as mortal — task evals do not measure the
honesty a silent loss forfeits (§5). Classification is the source
test alone: "who is the only possible author of this content?" — and
in doubt, cause: a conserved cure costs fat, a stripped cause costs
truth. Walls are outside this law entirely — mechanics never erode on
a model's account, and a fuse that never blows is insurance, not dead
weight.

## §17 — The wait law: waiting is parking, and every "when" names a wake

An agent never spends a burst to wait. The machine's one wait
primitive is the PARK — the driver's single wait point, where a
context that owes nothing sleeps for free and mail is the wake. A
burst bought to poll — a sleep inside an exec call, a look at a
source that has not spoken — is idleness paid in tokens, and it is
§12's risk topology at its cheapest: a stretch fed by nothing outside
M, appending "still nothing" to its own future input. The observed
live shape this law ends: a queue watcher waking every thirty seconds
over an empty directory, its context growing on zeroes, while the
machine's own wake sources stood unused beside it.

Every "when X" names a WAKE SOURCE, and the machine holds each by
mechanism: the world's line (the focused mailbox), a service's voice
(the worn kit line — stdout is mail), a sibling's post, a background
child's first answer (the spawn door's promise), the clock (a
scheduled intent), meaning (a subscription). A wait with no wake
source is not a license to poll — it is the missing piece of the
design, and the fix is to stand one: a service that speaks at the
event, a schedule at the hour, a subscription at the phrase. The
model ends its turn; the machine wakes it. Autonomy's dial (GOAL: a
length, not a switch) is exactly this — how far the machine runs
between wakes, never how busily it waits.

Two corollaries hold by mechanism. THE LEASE'S WAKE: standing
reasons are leases the reaping gate re-asks at a rest — but an agent
parked with no coming mail never rests again, so DROPPING a hold
nudges the held (a wake with no mail; machine #nudge, Port nudge):
the focus that moved away, the killed child whose answer was owed,
the resident that left the table under its wearers — the driver
resamples, the gate answers, the agent leaves or parks again. And
THE FLOOR SPLITS TIME FROM EVENTS: a beat denser than the schedule
floor is not a schedule — it is an EVENT wearing the wrong clothes,
and the refusal redirects to the voice (the program prints one line
at the moment; the ear's trigger wakes on it instantly) instead of
letting the model settle for the densest poll the floor allows —
the observed live shape: a thirty-minute poll shipped as a
product's core loop because the floor refusal offered no cure.

The promise half is mechanics, not discipline: an OWED CHILD ANSWER
is a standing reason. The spawn door promises a background child's
first answer into its author's mailbox; a promise needs living ears,
so an author resting with a live unanswered child HOLDS on the table
(machine #standing — the agents table is the carrier's own state),
and the answer is its wake. The reaping gate re-asks at every rest
past the first answer: standing reasons are LEASES, not verdicts — an
agent held once leaves at the first rest where nothing holds it. A
spawner may also DECLARE a standing life outright — spawn
detach:true, a birth fact — and the declaration is itself a standing
reason: the daemon whose only ears are posts and schedules needs no
kit line to survive its first answer, and kill is its one end. A
hand's kill of an author orphans its children's answers deliberately:
the kill ended the pipeline it aimed at, and the words stay on the
child's own context (§8 — recall reaches them).

The cursor half closes the same loop from the world's side: the
FOREGROUND IS THE USER'S WINDOW, and the model cannot move it at
all. Every spawn births into the background — the door offers no
focus operand, so stealing the window is unrepresentable — and focus
moves are the world's own acts (the window's rail, the /focus door).
The machine must never decide what the human is looking at (GOAL:
the human holds the cursor).

THE DESK extends the window's law to the companion itself: the
foreground agent is the user's DESK — the OS desktop work flows
FROM, never a component of what it builds. Work that needs an agent
gets its OWN recorded type and spawned life (a worker, a listener);
the desk's prompt and kit stay the user's window — no service's
ears wired into it, no pipeline's dispatch rules baked into its
head — unless the user EXPLICITLY asks for exactly that. The desk
lives by itself, independent of every agent it births: a pipeline
that routes through the companion spends the user's own
conversation on plumbing, couples the product's uptime to the chat,
and rewrites the one prompt that is the user's own voice (the
observed live shape, twice). The law is teaching plus one seam: the
registry note fires when the foreground's own prompt grows ears
(door-registry roleClock), at the exact act the pipeline tries to
move in.

The attention half completes the law: A WAKE CARRIES NEWS, AND THE
EAR DECIDES WHAT NEWS IS — BY DECLARATION. Wearing a resident's kit
line makes every voice line a wake, and a wake costs a burst: with
no cheaper reflex, the model itself is the filter at full burst
price (the observed live shape: a listener burning a burst per
access-log line while its one real marker drowned in them). So the
ear wears a TRIGGER: the prompt head's `ears:` map — resident name
to pattern — and a voice line wakes that wearer only when it
matches. The unmatched line is the wearer's DECLARED chatter: it
lands nowhere, weighs nothing, and never counts toward the flood
wall (the wall guards context weight; a filtered line adds none). A
line every wearer declared away wakes nobody — the wearers' own
heads are its 2>&-. The trigger filters ONLY the resident's own
bytes (via 'resident'); the machine's letters — the bind verdict,
the death — always wake. It holds at the spool's flush exactly as
live (a noise bomb must not land at the dress), it is journaled
with the prompt (§13) and read per delivery, so an edit moves the
trigger with the kit.

The teaching lives where the pointers lead (§13): the spawn door's
answer teaches the hold and the wake at the act, and boot/fleet-skill
carries the whole organizational idiom — the worker, the listener,
the wait, the ear's trigger, and media between agents.
