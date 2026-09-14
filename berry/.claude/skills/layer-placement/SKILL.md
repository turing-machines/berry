---
name: layer-placement
description: The historical criterion for placing an operation on its layer — medium, primitive operations, processor mechanics, policy, monitor, world, or the semantics owner. Derived from CS canon (EDSAC, Atlas, Hydra, Denning, Stonebraker). Use whenever a new Berry operation, organ or instruction is proposed and the question is WHERE it belongs.
---

# Layer placement — the criterion history actually used

When a new capability is proposed (an instruction, a service, a tool, a
derivation), do NOT ask "is it useful". Ask WHERE it belongs. History
answered this question the hard way between 1949 and 1981; apply its
razors in order and place the operation before writing a line.

## The two razors, applied in order

**1. The medium razor — which medium does the operation touch?**

- The machine's own MEMORY → Processor operations. A store was user-mode from
  EDSAC (1949); a memory scan had native instruction precedents (S/360 TRT, x86
  REP SCASB, CAM/TCAM; today in-storage scan offload moves search DOWN
  into the controller, never up).
- A second-TIER named world — files, directories, devices → OS territory.
  The file system is an OS invention (CTSS 1961, Multics 1965) because it
  manages a world OVER devices: naming, allocation, protection, drivers.
- The OUTSIDE → ports/world territory, never the machine's.

Berry corollary: the tape is ONE medium with memory semantics — the
memory/files split that birthed the OS storage layer does not exist by
construction. Check each OS-shaped concern individually: naming → bind
(the TLB analog), allocation → dissolved by content addressing (the
address is computed, placement has no chooser), protection → append-only
physics + mask, device → none. If every concern dissolves or already
lives in another word, what remains belongs to Processor. Files DO exist in
Berry at the world boundary (disk/workspace), outside Processor.

**2. The policy razor (Hydra 1975; X11 1987: mechanism, not policy) —
does the operation contain a CHOICE someone must own?**

- No choice inside → mechanism → it may become a primitive operation or belong to the medium.
- A choice inside → policy → it rises to the supervisor/monitor (the
  slice, the backoff, eviction, scheduling).
- A choice about MEANING → it goes to the semantics owner (the model,
  the context instructions, the operator) — and only its mechanical part hardens
  downward.

## The three-way split every resource story converges on

Paging's history (1950 → 1981) untangled ONE confusion into THREE
entities. Apply the same split to any "not everything fits" problem:

1. **Physical residency** (where the bytes are) — TRANSPARENT by law: an
   evicted page returns bit-identical. Became OS and stayed OS forever
   (CTSS swapping 1961; Atlas replacement policy 1962; Berry: the
   monitor's eviction policy, §12.9 pins the invisibility).
2. **Translation + fault detection** — the ONLY part that became the
   processor (Atlas 1962 → S/370 DAT/TLB 1970–72; Berry: bindings as the
   software-managed TLB, ContextOverflow as the page fault, the loop's
   truncation as demand paging).
3. **The semantic working set** (what MEANING stays visible) — a LOSSY,
   deliberate act: detail replaced by a summary. It NEVER became
   hardware or OS wholesale, because only the semantics owner can write
   the summary (overlays 1950s → Stonebraker 1981: databases refuse
   transparent paging and reclaim the cut → DB checkpoints → the era's
   /compact). BUT its mechanical part is processor-class and always was:
   return-with-value and the stack pointer's move — a user-mode,
   register-write, semantic cut of one's own visible past, in every CPU
   since the subroutine. Berry: compact = the SP class; the summary is
   the model's, the "when" is judgment or policy, the register write is
   a Processor operation.

Confusing layer 3 with layer 1 ("isn't compaction just swap?") is the
exact mistake history spent thirty years untangling. Never remake it.

## The closure criterion for primitive operations

An operation becomes primitive only by passing ALL of:

- inexpressible as a composition of the existing words;
- inexpressible as a tool of the world;
- inexpressible as a computation of the monitor (data + instructions over the
  tape);
- no choice inside (the policy razor);
- cannot hang — bounded, or async by the trap-pair (the pair IS a
  split-transaction protocol: issue, run, complete); a wedgeable
  instruction is unrepresentable — the machine always runs;
- its law holds by construction, never by the model's discipline
  ("the cut lands on a chain block" must be physics, not etiquette).

"Expressible but only as a fragile multi-step ritual" is a REAL
admission ticket — Wheeler's jump was a convention until the dropped
ritual hardened into call; Berry's return context exists because a live
model dropped the switch-back. Measured dropped rituals harden into
mechanism; imagined ones do not.

## Failure smells

- **Transparency violated**: a "cache" or "optimization" that changes
  what a reader sees is not a cache — it changed layers. An index is a
  lawful cache of the log ONLY while the semantics (whole medium, one
  order) stay identical — the TLB test.
- **Policy leaked down**: a chooser buried in silicon or in a handler
  (what to evict, what to index, when to preempt) — lift it to
  policy/monitor.
- **Semantics leaked down**: mechanism writing the summary, the machine
  speaking for the model — lift it to the owner.
- **The OS reflex**: calling something "OS-level" only because its
  FILE-WORLD cousin was (write→creat, scan→find). Check the medium razor
  first; the cousin may live on a medium Berry does not have.
- **Computation smuggled into the floor**: relevance, ranking,
  embeddings, transforms — computation is an organ (the model) or a
  world tool, never an opcode.

## Berry anchor table (precedents to cite, not re-derive)

| Operation | Choice? | Floor | Canon anchor |
|---|---|---|---|
| put | no | Processor | store, EDSAC 1949 |
| grep | no | Processor | TRT / REP SCASB; in-storage scan |
| compact (the write) | no | Processor | SP/return-with-value |
| compact (summary, when) | yes | model / policy | overlays; Denning 1968 |
| search index | yes | medium microarch / monitor cache | TLB; DB index |
| eviction | yes | monitor | Atlas 1962 |
| scheduling, slice, backoff | yes | policy | Hydra 1975 |
| switch/send/return | yes | monitor extracodes | OS/360 1964; time-sharing post 1961 |
| files, workspace | yes | world | CTSS/Multics FS |
| semantic retrieval | yes | tools / the model | the search engine over grep(1) |
| close | operator's | port act | LPSW privilege |
