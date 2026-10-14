# Reflection as an ordinary agent

`package.yaml` declares one ordinary public agent. Invoke `reflect` directly or
choose Reflection in Scheduled. Both accept:

```json
{"sourceKey":"notes","checkpointKey":"reflection-checkpoint"}
```

The source is an explicitly supplied shared State value such as
`{"text":"The review deadline is tomorrow; final approval is missing."}`.
The two keys must differ. Grant the agent State read/write, notification publish
and one generation connection. The private review routine narrows its external
Tools to none. It judges supplied text; it cannot search private History, email,
files or credentials. It receives at most 30,000 characters from the supplied
note. The model connection and per-execution limits belong to preparation and
scheduling, not this package.

No source or an unchanged source version returns `unchanged` without inference.
A new note is claimed with State CAS before review. The decision is retained;
`notify:false` returns quietly, while `notify:true` invokes the ordinary
notification Tool explicitly. A returned routine result is not a notification.
An unresolved review/publication remains a `review_required` checkpoint after
restart. Inspect the original execution and notification receipt before deciding
how to reconcile it. A new scheduled occurrence never assumes an uncertain
external action is safe to repeat. Deleting a checkpoint discards this protection.

`examples/machines/background-agents/machine.yaml` is a separate example host
with both this package and [Inventory monitor](../inventory-monitor/README.md).
It performs no work at startup. Prepare with the selected model credential,
supply only test data, and create an explicit schedule through the client or
authenticated `schedules` resource. Use an isolated State/workspace/profile for
experiments. The regular user's grants and selected packages are independent.

The reference is intentionally a bounded policy example. Its source-version
watermark is not a universal relevance detector, and a simple two-note live trial
cannot establish general reflection quality. `tests/background-agents.test.ts`
checks mechanics with controlled judgment; `agent-reflection-live` evaluates the
same package with a real configured model and a finite estimated allowance.
