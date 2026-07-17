# SECURITY — the threat model, honestly

This platform runs model-directed computation with durable state. What
follows is what an operator must know before exposing it to anything.

## The computer is the sharpest edge

`call` executes model-authored code. The **default adapter is the
host**: a real process boundary, a fresh scratch cwd, a minimal env,
time and output fuses — **but not a jail**. Model-authored code runs on
the operator's own machine, with the host's filesystem and network
(docs/COMPUTER.md names this in full). Choose your wall:

- `COMPUTER=docker` — the jail: one container per session,
  `--memory/--cpus/--pids-limit`, `no-new-privileges`, layered kill
  walls, a boot reaper for crashed owners. **This is the production
  setting.** The jail runs as **root inside the container** — a
  deliberate grant: package managers work (apt-get, pip), because a
  machine that is a PC installs software, and the container boundary
  is the wall being paid for anyway. The price is honest: a container
  escape now lands root's blast radius, so the wall's quality is the
  runtime's (keep the daemon patched; user-namespace remapping is the
  operator's hardening dial), and root-written files on the bind
  mount are cleaned through the jail itself (the adapter holds this). The network is a dial on the
  same wall: `COMPUTER_NET` (a per-jail network — tenants on one host
  share no wire; an operator's egress network; or none at all) and
  `COMPUTER_PROXY` (a filtering proxy's names in every call's and
  resident's env). infra/egress is the canonical enforcement stack;
  unset, egress is open and priced below.
- `COMPUTER=off` — no execution at all.
- default (host) — for operators who accept the risk on their own
  machines. Named sessions persist workspaces under the OS tmpdir.

The daemon door sharpens the same edge in TIME: a resident is
model-authored code running **continuously**, not for one fused call —
a listener the model stands today runs all night, with the keyring in
its env and the host's network. The walls are `DAEMONS` (how many
stand), `DAEMON_MAIL` (how loud each may be before it is killed), the
per-line cap, and the journal (every stand and stop is a DAEMON
record; `lookup("/machine")` lists who stands right now). The duplex
wire (the door writes lines onto a resident's stdin) adds no new edge:
the model already authors the resident's whole body — anything it
could tell one over stdin it could have written into it, and the
spoken ask itself lands on the trajectory like every tool_use. An
egress wall is a dial here, not a default: unset, a resident reaches
whatever its network reaches — the open-computer trade this file
already names; on the docker jail the operator arms
`COMPUTER_NET`/`COMPUTER_PROXY` and the resident's env carries the
proxy names exactly as every call's does. The host adapter holds
residents with the host's own network — it has no wire wall by
nature. The docker adapter stands a resident in the machine's one
jail under the same resource walls.

## The served machine refuses to start open

`cmd/serve` will not listen without `RATCHET_TOKENS`. Auth is bearer
(or `x-api-key`, the harness convention), compared timing-safe. TLS is
deliberately not here: terminate it at your reverse proxy — the wall
belongs to the deployment. `/healthz` is the only unauthenticated door
and is content-free.

`AUTH_URL` arms a second link: a Better Auth session (the identity
service, `cmd/auth.ts` — its own process, its own database) admits its
account holder as a **member** — the operator doors stay behind the
operator's tokens. The link is fail-closed: a down auth service admits
nobody. `AUTH_CACHE_MS` trades that check's round-trip for a named
weakness — a revoked session lingers at most the ttl; refusals are
never cached.

`MEMBERS` mounts the members book and the book then GOVERNS the
sessions (docs/CONFIG.md has the shape): the owner is admin, a listed
principal holds exactly its granted seat — member (the working seat)
or viewer (the watch doors alone) — and an unlisted session is refused
in words. A member's line lands as a LETTER wearing the sender's
identity (CANON §6): the room hears who speaks, and the model can no
more forge a member's line than the operator's. HONESTY, said whole:
a seat is a seat at the PC. Members share ONE room — one context, one
journal, one exec environment; every member's vault NAMES ride every
call (the operator's ring shadows first), so a member's sealed values
are consumable by work other members start. Granting a seat hands a
chair at the machine, never a tenant view. The viewer executes nothing
and holds no vault.

## The archive holds everything — that is its job

The journal is the machine's life (CANON §8/§10): every message,
forever, including whatever secrets pass through conversations.
Consequences:

- **secrets**: the keyring (core/secret — the port; adapters/secret-env
  and adapters/secret-file — the media) is the ONE path a credential
  can take that never crosses the journal. The operator provisions a
  NAMED secret outside the machine — `RATCHET_SECRET_<NAME>=<value>`
  in the server env (the prefix IS the provisioning), or the encrypted
  vault (`KEYRING`+`KEYRING_KEY`, provisioned by `cmd/secret.ts` with
  the value on stdin — argv is ps-visible) — and every provisioned
  name rides every call's environment: a tool reads `$NAME`. The
  docker jail gets bare `-e NAME` flags with values in the client env,
  so a secret never appears in argv. The model sees the NAMES
  (`/machine` lists them) and never needs the value in its mouth.
  Without the keyring there is NO path: the computers clear the env
  deliberately, and the only way to hand a tool a key is to speak it —
  and a conversation that SPEAKS a secret journals it forever (the
  record door smells credentials and says so — a note, never a wall).
  Open-sandbox honesty: code the calls run CAN read and exfiltrate the
  keyring's values — the keyring keeps secrets out of the archive, not
  away from the model; that boundary is named, not solved. What
  narrows where a read value can GO is the egress wall: on a clamped
  network with an allowlist proxy (infra/egress) the stolen bytes
  have no open wire to leave on. Mount `store-shred` if erasure of a
  spoken secret must be possible: content is enveloped per-item
  (AES-256-GCM), and `destroy` kills keys, not bytes.
- **the intake and the per-principal vaults**: with `KEYRING_KEY` set,
  every principal gets a vault of their own (`<KEYRING>/users/`,
  secret-file envelopes under the machine passphrase), managed over
  the `/vault` doors — names and quarantine hints out, values
  write-only in. The wire's intake (deterministic regex at `/input`,
  never the model) catches a pasted credential at the ONE point it is
  not yet on the eternal journal: `NAME=value` seals into the sender's
  vault, a bare credential whose shape names its service seals under
  the shape's own name (a BotFather token as `TELEGRAM_BOT_TOKEN`), a
  shapeless one quarantines until its owner names it, and the machine
  receives the rewritten line. Three trades, named:
  the scent is deliberately conservative, so a credential shape it
  does not know still lands on the journal (the sentry then stops the
  model from multiplying it); the exec environment is ONE ROOM — every
  vault's names ride every call's env, so members of one machine can
  read each other's values through any tool (provenance and
  door-scoping, not tenancy — the operator's ring is layered first, so
  no member shadows an operator name); and an intake fault fails open
  (the line rides as sent) — a vault outage must not silence the wire.
- **the key directory**: without `SHRED_KEK`, shred keys rest in
  PLAINTEXT beside the journal — whoever holds the disk holds the
  content, and the shred only answers erasure, not theft. `SHRED_KEK`
  wraps every key under a named master that lives only in the env
  channel: the disk alone is then ciphertext all the way down, and
  `cmd/vault.ts rotate` answers a leaked master in kilobytes. Custody
  of the KEK is the operator's craft — that boundary is named, not
  solved.
- **erasure/GDPR**: `cmd/retain.ts` over a shredded archive destroys by
  age with immortals protected (binding-referenced messages, live
  registers). An unshredded archive keeps everything and says so.
- **backup**: the journal file (+ `.blobs`, + the keys directory if
  shredded) IS the backup. Excluding the keys directory from a backup
  makes that backup erasable by destroying keys locally; including
  WRAPPED keys is safe against theft of the backup alone (no KEK, no
  content) but still extends a destroyed item's life for whoever holds
  both — retention stays the shred's latency either way.
- **portability**: `cmd/move.ts` copies an archive across media
  (fs↔pg) verbatim — sign chains and shred envelopes travel as bytes,
  so the copy proves and opens exactly like the original, with the
  same keys.

## The foreign plane

The harness socket journals OTHER harnesses' traffic on the foreign
plane (agent 0, or a NEGATIVE id per attributed worker — a space
disjoint from the native agent table's positive ids, so a foreign
caller can never name a native agent). It answers both wire faces —
`POST /v1/messages` (Anthropic) and `POST /v1/chat/completions`
(OpenAI) — and forwards each to the machine's OWN model, so a harness
on either format runs on the machine's provider and model, whatever it
asked for; the model that actually spoke is stamped on every burst
(§15), never the requested id. It is subject to the same shredding and
retention; it is disabled with `HARNESS=off`.

## The walls an operator can raise

- `RATCHET_TOKENS=tok=alice` — named members: they speak, watch and
  upload; every line rides bare — who spoke is the wire’s knowledge (/whoami), never noise in the messages; the operator doors stay
  the admin's. Provenance and door-scoping, not tenancy — one machine,
  many mouths. Tokens are hashed before the timing-safe compare; a
  name is recognized only when the `=` tail looks like one, so a
  secret's own `=` padding stays part of the secret.
- `GATE=record` — the call door runs only RECORDED tools (named,
  versioned, auditable in the registry); ad-hoc model code is refused
  and told the way in.
## What is NOT here yet, named

No tenancy (registers and memory are one machine's), no taint
PROPAGATION (origins are labeled at every door — post, board, harness,
members — but a label does not yet follow content through compactions),
and the egress wall is OFF by default on a SELF-HOSTED machine: unset
dials leave the computer's network open — the reference stack's
open-sandbox trade (its RFC-0069), taken with eyes open. The dials
stand where the wall can be enforced (`COMPUTER_NET`,
`COMPUTER_PROXY`, infra/egress: a per-jail network closes
tenant-to-tenant on one host, the clamped egress network with its
allowlist proxy closes exfiltration and mail abuse, the host tables
close the metadata endpoint and the jail-to-host path); the hosted
cloud stack ARMS them by default (cloud/deploy rides the egress
compose and bakes the dials into every birth record — wall.sh on the
host is the operator's one manual step, named in its env.example). The host adapter stays open by nature, and the
embedded DNS still resolves on a clamped network — a DNS tunnel is
the named residual (infra/egress/README.md). What arrives with a
trigger: taint propagation (evidence of labeled origins laundered
through summaries) and true multi-tenant serving.

Report vulnerabilities via the repository's issue tracker.
