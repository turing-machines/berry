# The ops eye — scrape, page, act

The fleet already measures itself (`GET /fleet/metrics`, walled
by `FLEET_TOKEN`): standing machines, total lives, wake percentiles,
per-pod RSS against the heap cap. This directory is the half that
WATCHES it — prometheus scrapes, alertmanager pages, node-exporter adds
the host's own disk/RAM truth. Without it the ops eye is a JSON door
nobody looks at; the levers in cloud/SCALING.md fire on dashboard
facts, never folklore.

## Standing it

```
FLEET_TOKEN=<the fleet's token> sh infra/ops/up.sh
```

Then put a real destination in `alertmanager.yml` (one webhook — ntfy,
Slack, PagerDuty bridge) and `docker compose -f infra/ops/compose.yaml
restart alertmanager`.

Everything binds the host loopback: prometheus `127.0.0.1:9909`,
alertmanager `127.0.0.1:9910`, node-exporter `127.0.0.1:9911`. Expose
a dashboard through your own edge if you want one; the alert pack
works headless.

## What pages, and which lever it names

| alert | trigger | the move |
|---|---|---|
| FleetDown | fleet unreachable 2m | restart/logs — total outage |
| EmbedderDown | TEI unreachable 5m | recall degrades silently fleet-wide |
| WakeP95High | wake p95 > 5 s for 10m | checkpointed wake (SCALING lever 3) moves up |
| PodDown | a pod's stats door dark 5m | respawn loop or wedged shard |
| PodRssNearCap | RSS > 90% of heap cap 10m | rebalance K / raise FLEET_POD_HEAP_MB |
| DiskFilling | host disk < 15% free 15m | journals only grow — add volume, archive lives |

The per-machine `/metrics` (every machine serves its own, admin-token
walled) stays a debugging door — at fleet scale you scrape the FLEET's
aggregate, not twenty thousand ports.
