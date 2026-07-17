# REFACTOR — to the resident law (docs/RESIDENT.md)

A MORTAL working plan: it dies by deletion when the last phase lands.
Target state lives in docs/RESIDENT.md; this file only sequences the
erosion. Standing constraints over every phase:

- **The archive is forever** (CANON §10): journal dialects only grow.
  No phase retires a record kind or field; new meaning = new field,
  absence reads as the old meaning; eternity fixtures stay green.
- **Tests green at every phase boundary**; a phase that cannot land
  green is split, never forced.
- **No new capability rides in**: this is placement surgery (CANON
  §11). The mind socket stays passive (RESIDENT §G).
- Boot identities stay `<name>/1`; digests swap in boot-identity.json.

## Phase 0 — The seam contract (no behavior change)

Goal: the shipped driver loses its private hand into the machine.

- `machine/ctx.ts:134` `DriverCtx = MachineCtx` — replace with a
  NARROW `HarnessCtx`: exactly what the seams offer (read own plane,
  append via the socket path, dispatch doors, park/wake, nothing
  else). The driver compiles against it; the machine implements it.
- Freeze rules, grep-enforced from now on: no new `kind ===` branch
  over resident state; no new native-vs-foreign branch; no new import
  from `machine/` internals into the driver.

Exit: full suite green; `driver.ts` imports only the seam surface.

## Phase 1 — One identity, one roster, one glass

Goal: three id schemes (agent:number+system, plane:number+name,
resident:name+kind) collapse into name-keyed roster; every resident
gets a readable lane.

- Server: one `/roster` view joining today's `/agents` (actors/
  session.ts), `/planes` (session.ts:566-631), `residents()`
  (machine.ts:565-571). Old endpoints keep serving until Phase 5.
- Lanes for services: a service's voice and typed lines land on its
  OWN plane (the existing PLANE/guest mechanics — dialect grows, no
  new kind), in addition to the wearers' mail. A service's life
  becomes readable as a chat and replayable.
- App: one rail, one renderer. Kill the structural fork:
  app/chat/AgentsRail.tsx:46-69 (two map loops), App.tsx:435,451-465
  (ChatFeed vs GuestChat switch), useChat/useGuests dual state. The
  guest renderer (already reusing ChatFeed) becomes THE renderer;
  native chat is the roster entry whose harness is the default.

Exit: window shows one list; a service's lane reads as chat; old
endpoints still answer (SDK untouched until Phase 5).

## Phase 2 — Kind erosion

Goal: `kind: 'service' | 'mcp'` dies; dialect becomes a wire property,
standing-source becomes a land property.

Kill-list (branch sites to dissolve, from the survey):
- machine/residents.ts:242,247,249 (attach fork → wire-dialect
  resolution), :275,:408 (the tag), :794-797 (stdin gate → "does this
  wire accept raw lines"), :994 (death phrasing).
- machine/machine.ts:568; machine/views.ts:119,125;
  actors/session.ts:602.
- machine/door-computer.ts:113,443,467; machine/door-registry.ts:478,
  611 — phrase off wire properties.
- machine/reconcile.ts:48,56,62 — the demand law keys on STANDING
  SOURCE (kit-derived vs journal-carried), a land fact, not a kind.

The MCP protocol stack (core/mcp, adapters/mcp-sdk) is untouched — it
becomes the framed-dialect LENS on the voice wire, which is what it
already is mechanically (wires.message vs wires.line).

Exit: `rg "kind" machine/ actors/` shows no resident-kind branches;
DAEMON records unchanged on disk; service/mcp test suites green.

## Phase 3 — Doors ride the socket (RESIDENT §D)

Goal: a cooperative request to the mind socket gets the doors executed
machine-side, inside the socket's loop — the precondition for a thin
extruded harness.

- actors/harness.ts `complete()` grows the inner loop: when the lane
  is cooperative (the shipped harness's contract), a burst ending in
  door tool_use dispatches through the same `dispatch()` the driver
  uses today, lands results on the plane, re-calls, returns the final
  burst. Streaming rides the existing pulse.
- Non-cooperative lanes are untouched: witness-only, exactly today's
  behavior (the honest degrade).

Exit: an end-to-end test drives a full multi-door turn purely through
`/v1/messages`; driver still runs natively (parallel paths, both
green).

## Phase 4 — Harness extrusion (the body for the shipped agent)

Goal: the shipped agent's loop becomes a per-turn process on its land;
the machine keeps no loops (RESIDENT §E).

- New top-level `harness/` (own barrel, CANON §1): the shipped
  harness as a program — wake with the resident name, read the plane
  head through the socket, run the turn (doors machine-side, Phase
  3), exit at the park. Stateless; M is machine-held.
- The machine's wake sources (mail, clock, subscription, nudge) stand
  the body via `computer.transport`/exec on the resident's land
  instead of igniting `drive()`; park = process exit; the reaping
  gate and standing law are unchanged — they were always machine-side.
- `chsh`: the land names its harness; absent = shipped default.
  Spawn/SPAWN dialect grows a field; absence reads as default.
- machine/driver.ts retires behind a flag first (one release of dual
  running), then is deleted with Phase 5.

Exit: full suite + doors eval green with the extruded harness; the
swap test holds — a foreign harness on the same land, same seams, and
the machine cannot tell (test asserts no machine code path reads the
harness field except spawn).

## Phase 5 — Legacy deletion, canon, teaching

- Delete: machine/driver.ts and its ignition (machine.ts:139,373,
  996-999); restore.ts:68 guest-skip generalizes to "planes replay
  into lanes, the fg lane is one of them"; session/server dual
  endpoints (/agents,/planes as separate shapes); UI dual paths;
  sdk/client.ts moves to the roster surface.
- Docs: TRANSPORT.md rewritten to the wire-dialect frame; CANON gains
  the resident law as a numbered §; RESIDENT.md absorbs what survives;
  this file is deleted.
- Boot volume: fleet/service/build teaching re-grounded in roster
  vocabulary (identities stay /1, digests swap).

Exit: greps of RESIDENT §B/§C hold repo-wide; eternity fixtures green;
eval (doors, made-then-served) green; this file gone.

## Risks, named

- **Per-turn spawn latency**: negligible vs model latency on host;
  measure in docker before Phase 4 lands (a warm-body pool is the
  fallback, machine-side, invisible).
- **Streaming**: after extrusion the window's live tokens ride the
  socket pulse (the guest-pulse path), not the driver's sink — Phase 3
  must prove parity before Phase 4 starts.
- **Restore**: agent-table assembly (restore.ts:244-294) must produce
  the same wake set when wakes stand processes; covered by the
  existing park/restore suites, extended per phase.
