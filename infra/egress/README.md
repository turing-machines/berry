# The egress wall — what leaves a jail, and where it may go

The jail walls resources by construction (memory, cpus, pids, disk,
time); the WIRE is a dial, off by default (SECURITY.md prices the
open trade). This directory is the enforcement for the dial's armed
positions — the declaration stays two env knobs on the machine
(docs/CONFIG.md), so it survives any later orchestrator; only the
files here are docker-host spellings.

## The three risks, and which layer closes each

| risk | layer |
|---|---|
| **exfiltration** — a prompt-injected model curls a keyring value out | the clamped egress net + the allowlist proxy: stolen bytes have nowhere to GO (`COMPUTER_NET=ratchet-egress`, `COMPUTER_PROXY=http://egress:3128`, this compose + `wall.sh`) |
| **tenant crossing** — one machine's jail reaches another's on the same host | `COMPUTER_NET=own` (a wire per jail, no shared bridge) — or, on the shared egress net, `wall.sh`'s within-bridge clamp (only the proxy answers); either way plus `wall.sh`'s INPUT guard (no jail speaks to the host) and the metadata rule (no jail reads the cloud's instance credentials) |
| **abuse from our IP** — spam relaying, scanning, a mining pool | `wall.sh`'s SMTP rule for direct mail; the allowlist proxy bounds everything else on the egress net |

The layers are independent: `wall.sh` alone (metadata + SMTP + the
host guard) is worth running on any fleet host, whatever the net
dial says; `COMPUTER_NET=own` alone closes the tenant seam with no
proxy at all.

## Standing the wall

```
docker compose -f infra/egress/compose.yaml up -d   # the proxy and its nets
sudo sh infra/egress/wall.sh                        # the host tables (rerun after dockerd restarts)
```

then per machine, in its env or its RESOURCES spec
(`computer.net` / `computer.proxy`):

```
COMPUTER_NET=ratchet-egress
COMPUTER_PROXY=http://egress:3128
```

The machine's surface then tells the model the truth ("EGRESS RIDES A
PROXY…"), the env of every call and resident carries the proxy names
ready-made, and the browser shim points chromium at them
(boot/browser-skill.md — chromium never reads the env's proxy names
itself). Domains are admitted in `allow.txt`; refusals land in the proxy's
own file: `docker exec ratchet-egress tail -f /var/log/squid/access.log`.

Verify from inside a machine: an allowed domain answers, any other
returns squid's 403 at once, `curl --noproxy '*' https://example.com`
(sidestepping the proxy) refuses at the clamp — REJECT, not a hang.

## What stays open, named

- **Unset dials mean open egress** — the default is the open-computer
  trade, priced in SECURITY.md, not a wall someone forgot.
- **The embedded DNS resolves on the clamped net too** (dockerd
  answers from the host's own socket, outside FORWARD) — a DNS tunnel
  is the named residual; the cure, where doors are not needed, is a
  resolver-less `internal` network, not more rules here.
- **The host adapter has no wire wall and never will** — it IS the
  host (docs/COMPUTER.md).
- **IPv6**: docker bridges here run v4; a deployment that enables v6
  mirrors wall.sh under ip6tables or the wall has a second door.

## The model wire on the clamped net

A jailed worker — a foreign harness stood as a SERVICE whose model calls
route back to the machine (`COMPUTER_SELF_WIRE`, docs/CONFIG.md, the
station) — needs those calls to reach the machine's own harness socket,
NOT the internet. That is CONTROL plane, and it must survive the egress
clamp. It is admitted by ONE narrow exception, off unless armed — the
model wire is not egress, so it never rides squid (routing the machine's
own control plane through the internet filter would hand the proxy the
traffic and cross the two planes; they stay separate).

```
# 1. the machine binds its harness socket where the egress bridge reaches
#    it. 0.0.0.0 is fine when the cloud SG exposes only caddy's 80/443
#    (the deploy's stance — every other port is closed at the edge and
#    token-walled); the tighter bind is the bridge GATEWAY (172.30.0.1
#    for the /16 here) — never a public address the wall's INPUT guard
#    (docker-bridge-scoped) does not cover.
# 2. wall.sh admits that one port, above the INPUT guard:
RATCHET_WIRE_PORT=<machine port> sudo -E sh infra/egress/wall.sh
# 3. the jail's env points at the gateway (the computer adapter injects it;
#    host.docker.internal is NOT used here — it resolves to the default
#    bridge, which the clamp refuses):
COMPUTER_SELF_WIRE=http://172.30.0.1:<machine port>
COMPUTER_SELF_WIRE_KEY=<a token the socket admits>
```

**Tenant isolation is split, exactly as the gateway's is.** The exception
makes the port REACHABLE from any jail on the bridge; the socket TOKEN
makes it USABLE by one machine's own jails alone — a cross-machine dial
gets 401. Reachability is the network's, authorization is the token's.
(The end state is a single fleet model-wire ingress that attributes by
token → machine → foreign plane, so the exception is one port for the
whole host, not a range; STATION-PLAN.md.)

**Verify from inside a jailed worker:** the injected `ANTHROPIC_BASE_URL`
answers (a model reply crosses), while `curl --noproxy '*'
https://example.com` still refuses at the clamp — the wire opened, the
internet did not.

Unclamped topologies (`COMPUTER_NET` unset or `own`, the default bridge)
need none of this: the self-wire reaches the machine across the network
gateway through host.docker.internal directly — proven in
`test/self-wire-jail.test.ts` (default bridge and own network).

## The same wall, one orchestrator later

The knobs are the portable half — a swarm or k8s fleet keeps
declaring `computer.net`/`computer.proxy` per machine and swaps only
the enforcement:

| here (docker host) | swarm | k8s |
|---|---|---|
| `COMPUTER_NET=own` per-jail bridge | one overlay per machine | namespace per machine + default-deny NetworkPolicy |
| clamped bridge + squid | the same squid as a service on a shared overlay; DOCKER-USER rules per node (wall.sh runs on each) | egress NetworkPolicy: allow to the proxy pod alone; squid as a Deployment |
| wall.sh metadata rule | wall.sh per node | NetworkPolicy egress deny to 169.254.169.254/32 (plus the cloud's own IMDS hop-limit/v2) |
| wall.sh INPUT guard | wall.sh per node | the node's own policy (jails are pods, not bridge neighbours) |
