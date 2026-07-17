#!/bin/sh
# The egress wall's host half — the rules docker cannot state itself,
# on the two tables container traffic actually crosses. Idempotent:
# our chain is rebuilt whole on every run, the hooks are inserted
# once. Run as root on the docker host, after every daemon restart
# (docker rebuilds its tables and forgets nobody's but its own):
#
#   sudo sh infra/egress/wall.sh
#
# What each rule closes (README.md maps them to the risks):
#   metadata  — the cloud credential endpoint answers no jail
#   mail      — direct SMTP relaying never leaves this host's IP
#   clamp     — on the egress bridge the proxy is the only way out,
#               and one jail never reaches another through it
#   host      — no jail speaks to the host's own services
#   wire      — the ONE named exception to `host`: a jailed worker
#               reaches its own machine's model socket (CONTROL plane,
#               not egress), armed by RATCHET_WIRE_PORT
#
# REJECT, not DROP, throughout: a refused connection names itself at
# once; a dropped one is a hang the model debugs as a network fault.
set -eu

CHAIN=RATCHET-WALL
BR=br-egress     # the clamped bridge — compose pins this ifname
PROXY=172.30.9.2 # the proxy's pinned address on it

# DOCKER-USER is docker's own hook for operator law over every
# forwarded container packet; present on any dockerd with iptables
# integration (the default), created here only if the wall runs first
iptables -N DOCKER-USER 2>/dev/null || true
iptables -N "$CHAIN" 2>/dev/null || true
iptables -F "$CHAIN"

# metadata: the cloud's instance-credential endpoint, reachable as a
# plain forwarded address from any bridge — the classic SSRF prize
iptables -A "$CHAIN" -d 169.254.169.254 -j REJECT

# mail: direct relaying burns the host IP's reputation; lawful mail
# rides a provider's API through the proxy's allowlist instead
iptables -A "$CHAIN" -p tcp -m multiport --dports 25,465,587 -j REJECT

# the clamp, on the egress bridge alone: replies return freely...
iptables -A "$CHAIN" -i "$BR" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
# ...within the bridge only the proxy answers (jail-to-jail on the
# SHARED egress net is exactly the tenant seam the wall exists for;
# same-bridge traffic does cross this table — br_netfilter is how
# docker itself polices bridges)...
iptables -A "$CHAIN" -i "$BR" -o "$BR" ! -d "$PROXY" -m conntrack --ctstate NEW -j REJECT
# ...and a NEW flow leaving the bridge for anywhere else refuses:
# the proxy, dual-homed on its own world net, is the one way out
iptables -A "$CHAIN" -i "$BR" ! -o "$BR" -j REJECT

# the chain rides DOCKER-USER's head, once
iptables -C DOCKER-USER -j "$CHAIN" 2>/dev/null || iptables -I DOCKER-USER 1 -j "$CHAIN"

# host: forwarded traffic never reaches the host's own sockets — that
# path is INPUT, not FORWARD, so the guard lives there: a NEW flow
# from any docker bridge into the host refuses (published doors ride
# DNAT + conntrack and stay untouched; replies are ESTABLISHED)
for IF in docker0 'br-+'; do
    iptables -C INPUT -i "$IF" -m conntrack --ctstate NEW -j REJECT 2>/dev/null ||
        iptables -I INPUT 1 -i "$IF" -m conntrack --ctstate NEW -j REJECT
done

# wire: the model wire is the jail's CONTROL plane — a jailed worker
# reaches its OWN machine's harness socket (the self-wire, COMPUTER_SELF_WIRE)
# and nothing else on the host. It is not egress: the internet stays
# clamped through the proxy above; this admits one host port for the
# machine's own model socket, from the egress bridge only, NEW only
# (replies are already ESTABLISHED). Inserted ABOVE the INPUT guard so
# it wins. Off unless RATCHET_WIRE_PORT names the port — the wall is
# otherwise byte-for-byte its old self. Tenant DATA isolation is the
# socket TOKEN, not this rule: a jail carries only its own machine's
# token, and a cross-machine dial gets 401 — the same reachable-then-
# authorized split the gateway uses (the machine binds this port on the
# egress-bridge gateway, never the public interface; README.md's recipe).
if [ -n "${RATCHET_WIRE_PORT:-}" ]; then
    iptables -C INPUT -i "$BR" -p tcp --dport "$RATCHET_WIRE_PORT" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null ||
        iptables -I INPUT 1 -i "$BR" -p tcp --dport "$RATCHET_WIRE_PORT" -m conntrack --ctstate NEW -j ACCEPT
    echo "wall: self-wire admitted on ${BR}:${RATCHET_WIRE_PORT} (control plane; token-authorized)"
fi

echo "wall standing: $(iptables -S "$CHAIN" | wc -l) rules in $CHAIN, INPUT guarded"
