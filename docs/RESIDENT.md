# ratchet machine — the resident law (one primitive)

The machine's population has ONE primitive. Everything that lives on
the machine — an agent the machine ships, an agent brought by any
vendor's harness, an MCP server, a web server, a watcher, plain code —
is a **resident**, and a resident is exactly:

```
resident = a NAME       (record-shaped, the one identity scheme)
         + a LAND       (durable: files, letters, its plane on the journal)
         + a BODY       (mortal: 0..1 process, dies without notice)
         + WIRES        (typed seams to the machine, listed below)
```

Nothing else may be known about a resident. What runs inside the body
is opaque by design — the machine is the computer, not the inspector.

## §A — The two seams

The machine knows a resident through exactly two seams, and every
capability, wall, and observation attaches to a seam, never to a type:

1. **The voice wire (stdio).** The body's stdout is speech, stdin is
   the keyboard, stderr is the log, exit is the death. A wire carries a
   DIALECT — raw lines, or a framed protocol (MCP's JSON-RPC) — and the
   dialect is a property of the WIRE, never of the resident: the same
   body could stand tomorrow under a different lens. A body may hold
   more wires (a listening port is a door lease); stdio is the
   universal minimum every process has.
2. **The mind socket (the model).** Every model call a resident makes
   crosses the machine's own socket. The socket is the interception
   point: today it witnesses, stamps provenance, meters, and grants the
   plane; what else it may do (dress, extend, manage) is policy layered
   later, never a second mechanism. The machine owns model egress —
   a body that cannot reach a vendor around the socket is what makes
   this seam an invariant rather than a convention (the jail's network
   and the MITM hold it).

## §B — Types are observed, never declared

There is no kind field, no `agent | service | mcp | worker` enum,
anywhere — not in the store, not in the roster, not in the window. What
a resident "is" is read off its wires: a resident whose traffic crosses
the mind socket is thinking; a resident whose wire speaks MCP framing
has tools; a resident that only serves a port is a server. The window
may render these observations as lenses; the machine never stores them
as identity. The rule is grep-enforceable: `kind ===` over resident
state is a violation.

## §C — The harness is a process; ours is the default

An agent is a resident whose body runs a HARNESS: the loop that reads
mail, calls the mind socket, and acts. The harness is named on the
land (one field; absent means the machine's shipped default), and the
machine treats every harness identically — spawn the body on the land,
deliver mail, witness the socket. "Native" is not a category; it is
the default value of one field.

The shipped harness is deliberately thin and STATELESS: it wakes on
mail, reconstructs its context from its plane (the journal is the one
authoritative M), runs the turn through the mind socket, and dies at
the park. Autonomy is the length of the turn — literally the lifetime
of the harness body. A foreign harness may instead hold its own M and
merely borrow the socket; then its plane is witness, not authority.
WHO HOLDS M is a property of the wire contract, not a type: a
cooperative harness gets machine-held history (free replay, glass,
compaction); a self-holding harness keeps its own and pays its own
memory. Both are first-class.

The honesty test, held forever: swap the shipped harness for a foreign
one and the machine cannot tell. The shipped harness reaches the
machine only through the seams — one private import into machine state
falsifies the whole law.

## §D — Doors ride the socket

For a cooperative harness the doors (T's fifteen operations) execute
MACHINE-SIDE, inside the mind socket's own loop: the socket sees the
model ask a door, runs it, lands the result on the plane, and
continues the burst — the harness body never carries a dispatch table.
This is what makes the shipped harness thin, and it is the same seam
that can later lend doors to any harness. A self-holding harness runs
its own tools; the socket only witnesses them.

## §E — The machine keeps no loops

The machine is the whole computer — journal, planes, mail, doors, the
process table, the two seams, the walls, restore — and runs NO
resident's loop. Wake sources (mail, the clock, a subscription, a
voice line) cause the machine to stand a body on a land; the body
loops; the body dies; the land remains. Supervision is the machine's
(stand, reap, re-stand per the demand law); thinking is never the
machine's own thread.

## §F — One roster, one glass

The window draws ONE list — the roster: every resident, keyed by name,
its plane readable as a chat, its keyboard reachable when a wire
accepts lines. Watching a foreign worker, a service's voice, or the
shipped agent's conversation is one renderer over one journal shape.
There are no separate agent/guest/resident rails, endpoints, or id
schemes; the plane coordinate is a journal fact, never an identity.

## §G — What this law does NOT license

The interception point stays PASSIVE until a capability is separately
justified: witnessing, provenance, metering, the plane grant. Dressing
requests, injecting tools into non-cooperative harnesses, and
substituting compacted prefixes are ladder rungs above this law — each
must arrive with its own honest degrade (when interposition cannot be
done safely, pass through and witness). And the archive law (§10 of
the canon) binds every step: journal dialects only grow; DAEMON,
SPAWN, PARK, PLANE and every archived kind replay forever under their
old meaning.
