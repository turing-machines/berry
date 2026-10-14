# Portable JavaScript computation

`JavaScript` supplies the core `CodeRuntime` contract. It owns one reusable Node
worker; each proposal receives a fresh bounded QuickJS heap. The worker returns
a pure Step proposal. Control alone accepts a transition and dispatches Tools.
Source, guest memory, input/output and compute bounds remain in `limits.ts` and
`javascript.ts`; scheduling does not change their accepted implementation hash.

An ordinary host owns and closes its own `JavaScript`. A host process that opens
several machines can explicitly provide one `JavaScriptPool` through
`HostOptions.codePool`. HostComponents acquires a separate `CodeUse` for each
host and closes only that use. The process composition owns and closes the pool
after its machine hosts. There is no ambient singleton or account/provider state
in the compute owner.

The pool has explicit worker and waiting-request capacities. It runs one
proposal per physical evaluator and visits waiting uses in round-robin order.
A full waiting queue refuses a new pure proposal before worker submission;
already queued work is retained. The ordinary standalone runtime keeps its
existing transport admission. These capacities are host engineering settings,
not token-plan or machine-count tariffs; production values require measurements.

Pool waiting and the underlying transport share the original thirty-second
admission deadline. A started proposal has the existing two-second compute
deadline and QuickJS interrupt/allocation bounds. Closing one use rejects its
queued requests and joins its original active computation without terminating
another use's evaluator. Worker loss fails the original proposal; it is not
automatically replayed. Other waiting uses can use a replacement evaluator.
Closing the pool joins physical worker termination. Idle workers do not keep
the process alive.

Only portable guest computation is shared here. This is not OS isolation for
host Components, native modules, shell commands, browser processes or workspaces.
History writers, credential custody, Machine state and Tool permissions retain
their existing owners. Full multi-tenant hosted placement, fenced activation,
eviction and isolated OS execution are separate release gates.

The supplied `tests/javascript-pool.test.ts` witnesses cover fresh heaps and
grants, fair burst service, explicit queue exhaustion, independent closure,
physical evaluator loss, original deadlines and ordinary HostComponents use.
The existing code suites exercise the unchanged guest semantics and replay
protocol. Synthetic server measurements must separately establish density and
tail latency; passing these witnesses alone does not qualify production pooling.

Design references: Node's [worker guidance](https://nodejs.org/download/release/v24.21.0/docs/api/worker_threads.html)
recommends pooling CPU work; [Piscina performance notes](https://piscinajs.dev/advanced-topics/Performance%20Notes/)
describe the queue/thread balance and the cost of frequent worker retirement.
Berry retains its existing confined evaluator and ownership instead of adding a
second Tool scheduler or another guest runtime.
