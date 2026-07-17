# CONFIG — every knob, one page

Configuration is environment variables, read once at the composition
root (env precedes src imports — the boot convention). Nothing here is
read by `core/` (CANON §1: the tool set is ambient-free); each knob names
its owner. Defaults are what an unset variable means.

## The model (adapters/model)

| knob | default | meaning |
|---|---|---|
| `MODEL` | `minimax/minimax-m3` | the model id — part of every derivation key (§4). `stub` mounts the offline model; ids with `/` route to OpenRouter, others to Anthropic native |
| `MODEL_URL` | — | mount ANY OpenAI-compatible wire (a gateway, vLLM, Ollama); the model id then rides verbatim |
| `MODEL_KEY` | `OPENROUTER_API_KEY`, else `unused` | the wire's credential (keyless local wires get `unused`) |
| `OPENROUTER_API_KEY` | searched upward in parent `.env` | the OpenRouter credential |
| `BURST_BUDGET` | `8192` | max tokens per burst — the told limit (`APPEND_BUDGET` is accepted as an alias) |
| `TEMPERATURE` | `0` | deterministic by default; >0 re-enables sampling as an explicit choice |
| `REASONING` | `off` | invisible thinking bills as output and starves bursts; `on` restores the model's default |
| `WIRE_TIMEOUT_MS` | `480000` | per-attempt deadline — a hung wire dies into a retry, never a spinner |
| `WIRE_LANES` | `0` (unbounded) | in-flight model calls per PROCESS at most — the burst-storm wall for hosts that stand many machines in one runtime (a pod): a queued burst waits FIFO, a preemption leaves the queue at once, a retry's backoff waits outside its lane |

## The embedder (adapters/embed-http)

| knob | default | meaning |
|---|---|---|
| `EMBED_URL` | `http://127.0.0.1:8600/embed` | a TEI-compatible server; `stub` mounts the offline trigram embedder. The model id resolved from `/info` rides every EPISODE — foreign-space vectors never serve |
| `EMBED_SNIP` | `1000` | chars embedded per message (the address is the opening's coordinate) |
| `EMBED_TIMEOUT_MS` | `30000` | the wire deadline — a hung embedder answers as a fault its callers already handle |
| `EMBED_LANES` | `4` | concurrent requests per addressing pass — an unbounded batch is a herd that causes its own timeouts; a failed item is retried once before its null is conceded |

## The machine spec (cmd/resources.ts)

`RESOURCES=<path>` names a JSON file of resource walls, written by
whatever provisions the machine (an operator's hand, a provisioning
system). Each named key WINS over its env knob; `null` means
unlimited; an unreadable spec refuses to start (a provisioned machine
never runs unwalled); unknown keys are said on stderr. The groups and
their knobs:

```json
{
  "compute":  { "model": "minimax/minimax-m3", "burst_budget": 8192, "turns": 256, "agents": 32, "tasks": 64, "context_window": 131072 },
  "computer": { "mode": "docker", "call_timeout_ms": 30000, "call_timeout_max_ms": 600000, "call_output": 4096,
                "memory_mb": 2048, "cpus": 2, "pids": 512, "disk_mb": 4096, "idle_ms": 900000 },
  "schedule": { "intents": 8, "floor": "30m" },
  "daemons":  { "standing": 4, "mail": 240 },
  "embed":    { "lanes": 4 },
  "wire":     { "streams": 16, "attach_mb": 10 },
  "vault":    { "entries": 64 },
  "registry": { "artifacts": 512 },
  "mail":     { "depth": 256 }
}
```

## The machine (policy, set by the composition root)

| knob | default | meaning |
|---|---|---|
| `CONTEXT_WINDOW` | `131072` | PRIMARY — the model's physical window, stood in (machine/policy.ts holds the one default); hit before the seed ripens means direct reclaim |
| `COMPACT_THRESHOLD` | derived: `(window − 2·budget)/2`, floored at `window/4` | tokens past which the context compacts in the background — derives DOWN from the window (machine/policy.ts compactThreshold; a wall computed up from the workload inverts the physics) |
| `RECALL_BUDGET` | `4096` | one recall delivery's weight at most (core/recall) — clamped further by the standing headroom below the compaction threshold, floored at `2048`, so a delivery never forces the compaction that would erase the asking turn; an over-weight episode lands as its working notes plus the islands nearest the query, every gap named with its exact read |
| `PREEMPT` | off | `1` arms level-1 preemption (mail cuts a burst between micro-ticks) |
| `BOARD_QUOTA` / `BOARD_THRESHOLD` | `4` / `0.35` | the board's walls: standing subscriptions per agent; the meaning-match floor |
| `DAEMONS` | `4` | the residents' wall: how many residents — MCP servers and services alike — may stand on the computer at once (the connect door; the knob keeps its operator spelling) |
| `BOOT_RESIDENTS` | `1` | `0` disarms the demand law — recorded MCP servers that live kits wear stand at power-on and every kit-moving boundary (docs/TRANSPORT.md); the journal's own residents rise regardless |
| `DAEMON_MAIL` | `240` | letters per hour one resident may mail — an MCP server's notifications, a service's stdout lines — before the flood wall kills it (mail is context weight: an unbounded writer compacts its hearers' memory away) |
| `AGENTS` | `32` | the agent table's wall: live contexts at most — birth refuses every hand past it, said in words (`0` disarms) |
| `TURNS` | `256` | bursts per computation: a loop that never rests parks at this wall and waits for a world line; a genuine rest repays the budget in full (`0` disarms) |
| `ARTIFACTS` | `512` | recorded NAMES at most — a record loop hits words, a re-record of a standing name rides free (`0` disarms) |
| `MAILBOX_DEPTH` | `256` | unread letters one sibling's post may stack in another's mailbox before it is refused in words (`0` disarms) |
| `INTAKE` | `512` | unread WORLD lines the machine may hold — RX plus the focused mailbox — before the next `/input` is refused in words (the door answers 429): backpressure the sender can read, never unbounded growth under a flood (`0` disarms) |
| `PARK_GRACE_MS` | `10000` | ms a burst still on the wire may outlive the shutdown before its wire is cut on the preemption line — the park lands at the grace, never at the adapter's own timeout, so a supervisor's kill window is honored (`0` disarms) |
| `INIT` | the machine's own boot text | replaces the boot agent's entire system prompt (an override on top of the boot volume) |
| `BOOT` | the shipped `boot/` folder | mounts a different boot volume: a folder of record files (`<name>.md`, a frontmatter head over a body) whose names bind at boot; `init` and `compact` fall back to the shipped texts when the mounted volume omits them |

## The computer (adapters/computer-*)

| knob | default | meaning |
|---|---|---|
| `COMPUTER` | host | `docker` mounts the jail (resource walls); `off` detaches execution |
| `COMPUTER_IMAGE` | `debian:stable-slim` | the jail's world (`infra/exec/Dockerfile` builds the canonical `berry-exec:1` — the everyday toolchain by construction) |
| `COMPUTER_DISK` | ephemeral | the jail's persistent disk — a host directory bind-mounted at /work: the ground (/work/home, every call's cwd and $HOME) and the machine's hidden plumbing (/work/.machine) live here and survive reboots and remounts; unset, a temp dir stands in and dies with the mount (docker only) |
| `CALL_TIMEOUT` | `30000` | ms per call — the time fuse; one call may ask its own `timeout` past it |
| `CALL_TIMEOUT_MAX` | `600000` | the ceiling on a call's own `timeout` ask — the model raises one call's fuse this far at most |
| `CALL_OUTPUT` | `4096` | tokens of output landed on the context, tail-truncated honestly |
| `COMPUTER_MEMORY_MB` | `2048` | the jail's RAM wall (docker only — the host adapter has no memory wall by nature) |
| `COMPUTER_CPUS` | `2` | the jail's CPU share (docker only) |
| `COMPUTER_PIDS` | `512` | the jail's process wall — a fork bomb dies here (docker only) |
| `COMPUTER_DISK_MB` | `4096` | the jail's disk wall — RLIMIT_FSIZE per process: no single file grows past it, on /work or the writable layer (docker only; `0` disarms) |
| `COMPUTER_IDLE_MS` | `900000` | a jail nobody called for this long powers down — sleep, not amnesia: the disk keeps every workspace, and a standing resident pins the jail awake (docker only) |
| `COMPUTER_NET` | (docker's default bridge — open egress) | the jail's wire: `own` — a network per jail, stood and buried with it (two machines on one host share no wire); `none` — no network at all (refused under declared ingress doors); any other value — the operator's named docker network (the egress net whose only way out is a filtering proxy — infra/egress); `host` is refused, it dissolves the jail's network wall. Spec key `computer.net` (docker only) |
| `COMPUTER_PROXY` | (none) | the egress proxy's URL, ridden into every call's and resident's env as HTTP_PROXY/HTTPS_PROXY (both case spellings; NO_PROXY pins the loopback) — convenience for lawful traffic, over the client env like the keyring, never argv; the WALL is the network (`COMPUTER_NET` names one the proxy is the only way out of). Spec key `computer.proxy` (docker only) |
| `COMPUTER_SELF_WIRE` | (none) | the machine's OWN harness socket, reachable from the executor — armed, it rides into every call's and resident's env as `ANTHROPIC_BASE_URL` **and** `OPENAI_BASE_URL` (`<wire>/v1`), so a foreign harness the machine runs (Claude Code, a home-grown loop, anything on either format) dials the machine's model wire instead of a vendor and runs on the machine's OWN model: its crossings land on the foreign plane, its spend on the machine's wallet. The socket answers BOTH faces — `POST /v1/messages` (Anthropic) and `POST /v1/chat/completions` (OpenAI). By topology: **host executor** `http://127.0.0.1:<PORT>`; **default bridge / `COMPUTER_NET=own`** `http://host.docker.internal:<PORT>` (the jail gains the host-gateway hosts entry automatically, minted only for a host.docker.internal wire); **clamped egress net** (`COMPUTER_NET=ratchet-egress`) `http://172.30.0.1:<PORT>` — the egress gateway, admitted by `RATCHET_WIRE_PORT` in `infra/egress/wall.sh` (the model wire is control plane, not egress; host.docker.internal cannot route on the clamp). Off by default |
| `COMPUTER_SELF_WIRE_KEY` | (none) | the token the socket admits, injected beside `COMPUTER_SELF_WIRE` as the harness's `ANTHROPIC_API_KEY` — a value the machine's own auth accepts (`RATCHET_TOKENS`, the owner token). Unset: the base_url rides but no key, and the socket's auth decides |
| `COMPUTER_INGRESS` | (none) | the jail's public doors, docs/INGRESS.md: publish addresses (comma list) landed at jail boot — slot i maps to jail port 8080+i. Two dialects: `ip:port` (a machine's own loopback address — the fleet's allocation, no shared port range to exhaust) and bare ports (published on 127.0.0.1). The wall is structural (no address, no publish flag, nothing reachable). Spec key `computer.ingress`; a hosted fleet allocates the addresses per plan |
| `INGRESS_URL` | (none) | the public URL per door (comma list, same order), told on the computer's surface — /machine names each public port and its URL, so the model can hand the user a working address. Spec key `computer.ingress_url` |

## The keyring (core/secret; adapters/secret-*)

| knob | default | meaning |
|---|---|---|
| `RATCHET_SECRET_<NAME>` | (none) | provisions the secret `<NAME>` from the environment — the prefix IS the provisioning; the value rides every call's env as `$NAME`, never the journal (SECURITY.md) |
| `RATCHET_SECRET_SERPER_API_KEY` | (none) | the platform's search credential — ONE key per deployment, the model-key pattern: the boot `web-search` tool rides Google (Serper) through it as its official face, and falls back to the keyless HTML faces without it; a user vault cannot shadow it (the operator layer wins) |
| `KEYRING` | `keyring` | the encrypted vault directory (AES-256-GCM per name, scrypt-derived key, per-vault salt; the name is GCM-AAD — a renamed envelope refuses) |
| `KEYRING_KEY` | (unset) | the vault passphrase — set it to mount the vault; `node cmd/secret.ts set NAME` provisions (value on stdin), `list`/`rm` manage; a vaulted name shadows an env name |
| `VAULT_QUOTA` | `64` | sealed names per principal at most, refused in words at the /vault door; the wire's INTAKE rides past it deliberately — a caught credential never leaks to the journal because a count said so (`0` disarms) |

## The archive

| knob | default | meaning |
|---|---|---|
| `STORE` | — (volatile) | a journal path on disk, or a `postgres://` URL for the enterprise store |
| `SIGN` | — | a keys directory: seals every record (hash chain + ed25519); `cmd/verify.ts` attests any copy against the public half |
| `SHRED` | — | a keys directory: envelopes content per-item; `destroy` kills keys (erasure), `cmd/retain.ts` expires by age. Stacks with SIGN — shred outside, sign inside |
| `SHRED_KEK` | — (bare vault) | `<id>=<hex64>` — the named master from the secret channel: shred keys at rest wrap under it (holding the key directory without the KEK is holding nothing). `cmd/vault.ts rotate` turns the master without touching content |
| `SHRED_KEK_RETIRED` | — | comma-separated retiring masters, readable through the rotation window; bare pre-envelope keys read forever |

The archive changes its medium with `node cmd/move.ts <from> <to>` —
each side a journal path or a `postgres://` URL, verbatim both ways
(chains and envelopes are bytes and travel; key directories stay with
the operator). The target must be a fresh archive; move cold ones.

## The served machine (cmd/serve)

| knob | default | meaning |
|---|---|---|
| `RATCHET_TOKENS` | — (**refuses to start open**) | bearer tokens: `tok` (the operator, admin), `tok=alice` (member: speak/watch/upload; a member's line lands as a LETTER wearing the sender's identity — an admin's rides bare), `tok=bob:admin`; harnesses may present them as `x-api-key` |
| `OWNER` | — | the account this machine was provisioned FOR (`user:<id>`) — that principal's session is the machine's admin; unset keeps every session a member |
| `MEMBERS` | — | a path mounts the members book, and the book then GOVERNS the sessions: `{"members": {"<principal>": {"role": "member"\|"viewer"\|"admin", "name"?, "email"?}}}` — a listed principal holds exactly its seat (viewer = the watch doors alone), an unlisted one is refused in words; the owner is admin listed or not; an absent or torn file is the EMPTY book (fail-closed). Unset keeps the shared-machine default: every session a member |
| `PORT` / `HOST` | `9420` / `127.0.0.1` | the wire; TLS is the reverse proxy's wall |
| `LOG` | human | `json` — structured exhaust on stderr |
| `LOG_VERBOSE` | off | `1` — op events log their full input/content at debug; the default logs the shape only (who, which door, how many chars) — tool results are trajectory, not exhaust |
| `HARNESS` | on | `off` detaches `/v1/messages` and `/v1/chat/completions` (the foreign plane, both wire faces) |
| `MITM` | off | `on` stands the egress MITM (STATION-PLAN M5): the transparent-capture face for a foreign harness that IGNORES base_url and dials a provider directly (Codex). It terminates TLS for the model hosts under a CA the jail trusts and forwards to the machine's own socket, so the harness runs on the machine's model without reaching the provider; every other host tunnels through untouched. The jail reaches it as its egress proxy (`COMPUTER_PROXY=<the MITM url>`) and must TRUST its CA — the one irreducible touch: bake the CA into the jail image's system store (`MITM_DIR`'s `mitm-ca.crt`, `update-ca-certificates`). Injects the machine's own admin token (`RATCHET_TOKENS[0]`) at the wire; the harness carries none. The fully-hostile case (a harness ignoring the proxy too) needs TPROXY/REDIRECT — host nftables, infra/egress |
| `MITM_PORT` | 8091 | the MITM proxy's listen port (jails reach it here via `COMPUTER_PROXY`) |
| `MITM_HOST` | `0.0.0.0` | the MITM's bind address — reachable from the jail (a loopback bind is not) |
| `MITM_HOSTS` | `api.anthropic.com,api.openai.com` | the hosts to INTERCEPT (comma list); every other host tunnels through verbatim |
| `MITM_DIR` | (none) | where the CA is minted + reloaded — set it so the CA (and the jail's trust of it) stays STABLE across restarts; unset, the CA lives only for the process |
| `GATE` | open | `record` pins the call door to the registry: only recorded (named, versioned) tools run; ad-hoc code is refused |
| `NOTIFY_URL` / `NOTIFY_QUOTA` | — / `30` | a webhook hears the machine's telling events (task-done, intent-fired, seed-loss…) behind a sliding hourly quota |
| `SCHEDULE` | — | a path mounts standing intents (`/schedule` doors) |
| `SCHEDULE_QUOTA` / `SCHEDULE_FLOOR` | `8` / `30m` | the standing walls: model-authored intents at most, and the densest self-wakeup period (operator intents ride uncapped) |
| `TASKS` | — | a path mounts named work (`/tasks` doors) |
| `TASKS_QUOTA` | `64` | running tasks at most — each is a live sibling driver; a create past the wall is refused in words (`0` disarms) |
| `STREAMS` | `16` | live `/stream` subscribers at most — past the wall the door answers 429 (`0` disarms) |
| `ATTACH_MB` | `10` | one `/attach` upload's size wall, in MB |
| `CORS_ORIGINS` | — (browsers refused) | comma-separated browser origins for the machine's own doors, reflected concretely; `*` for dev |
| `AUTH_URL` | — | arms the chain's second link: a Better Auth session (the identity service below) admits its account holder as a member (lines ride bare — humans are plain text); the operator doors stay behind `RATCHET_TOKENS` |
| `AUTH_CACHE_MS` | `0` (off) | the seam cache: positive answers only — a revoked session lingers at most the ttl, refusals always hit the service |

## The pod (cmd/pod.ts — a host process for several machines)

One process, many machines: each is stood from its own env file (the
same file cmd/serve.ts would read as process.env) and answers on its
own port; the runtime, the embedder client and the meter are shared.
Whoever supervises pods speaks the control door over HTTP.

| knob | default | meaning |
|---|---|---|
| `POD_PORT` / `POD_HOST` | `9490` / `127.0.0.1` | the control door: `POST /stand {dir}`, `POST /park {dir}`, `GET /machines`, `GET /healthz` |
| `POD_TOKEN` | — (**refuses to start**) | the control door's bearer |
| `POD_PARENT_PID` | — | the orphan guard: a pod outliving this pid parks its machines and exits |

## The identity service (cmd/auth.ts — its own process, `npm run auth`)

Better Auth mounted beside the machine; they meet only at the sessions
seam (`AUTH_URL` above). Accounts are opt-in furniture: no `AUTH_DB`,
no service — the tokens-only machine is unchanged.

| knob | default | meaning |
|---|---|---|
| `AUTH_DB` | — (**refuses to start**) | identity's own postgres, e.g. `postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth` (`npm run pg:up` serves it); schema is Better Auth's, migrated at startup |
| `AUTH_SECRET` | — (**refuses to start**) | the session-signing secret (32+ random chars) |
| `AUTH_PORT` / `AUTH_URL` | `8788` / `http://localhost:8788` | the service's wire and its public base URL |
| `AUTH_ORIGINS` | — (browsers refused) | comma-separated browser origins: reflected as CORS AND trusted for CSRF |
| `AUTH_REQUIRE_VERIFICATION` | off | `1` — sign-in waits for the verification letter |
| `AUTH_RESEND_KEY` / `AUTH_RESEND_FROM` | — (letters go to stdout) | the provider pair: an API key and a verified sender arm real mail |
| `AUTH_RATE_LIMIT` | on | the door's brakes (sign-up 5/min, sign-in 10/min, password-reset 3/5min per IP); `off` disarms a load test |
| `AUTH_GOOGLE_ID`/`_SECRET`, `AUTH_GITHUB_*`, `AUTH_APPLE_*` | — | social providers are config, not architecture: a provider exists the moment its env pair does |

## The eval (eval/run.ts — scenario knobs ONLY)

`CORPUS` (`2` = generalization corpus), `FILLERS_PER_FACT` (`2`),
`DRY` (`1` = offline transport check). Model and policy parameters are
**production's own defaults — the eval sets none of them** (CANON §3).
