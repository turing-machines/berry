# Berry language machine

Berry is a machine beneath agent compositions: configured resources, IO, and
common execution guarantees. The current implementation is the first foundation:
durable history, Control, attached executions, finite Tools, and a CLI. Native
language routines, model connections including Jev, external harnesses, streaming,
and the server are subsequent stages.

## Run the first program

Use Node 24 or later. TypeScript runs through Node's native type stripping.

```sh
npm ci
npm run check
npm start -- run /tmp/berry-machine.sqlite "A language machine runs programs"
npm start -- inspect /tmp/berry-machine.sqlite
```

The supplied code program calls a real word-count Tool and returns its report.
`run` creates a new root execution. `inspect` prints the recorded machine identity
and execution state. To resume an existing execution or cancel its attached tree:

```sh
npm start -- resume /tmp/berry-machine.sqlite <execution-id>
npm start -- cancel /tmp/berry-machine.sqlite <execution-id>
```

One process owns a storage file at a time, so close the running process before
opening that file in another CLI. SQLite may retain a `-journal` companion while
open or after a crash; preserve it for recovery. Put runtime data outside tracked
source. `/tmp` is only a disposable example, not a durable storage recommendation.

## What is implemented

- Content-addressed immutable JSON values and an ordered atomic journal.
- One SQLite main file, exclusive ownership, recovery and integrity checks.
- Recorded program continuations, distinct calls, attached children, and pinned
  binding versions. Ordinary Tools return data without receiving all of History.
- Granted binding IDs, shared call/step allowances, concurrency, deadlines,
  cancellation, and one accepted terminal outcome per call.
- Dispatch recorded before effects. Uncertain external calls are not retried.
- Explicit composition, strict TypeScript, dependency/cycle checks, and bounded
  test concurrency. There are no runtime npm dependencies.

This version runs trusted code. It cannot preempt synchronous JavaScript or
prove that a remote action stopped. Unresolved attempts after a process crash
retain capacity; an operator reconciliation API is not implemented yet.
The current machine API is for its trusted owner, not a multi-user access boundary.

## Design and verification

- [Implementation reference](docs/IMPLEMENTATION_REFERENCE.md): scope and stages.
- [Structure](docs/STRUCTURE.md): ownership and dependency directions.
- [History](docs/HISTORY.md): exact encoding, SQLite guarantees and limits.
- [Tools](docs/TOOLS.md): schemas, continuations, call and result contracts.
- [Model catalog](docs/MODEL_CATALOG.md): the next model-integration stage.
- [Manifesto](MANIFESTO.md) and [product hypothesis](PRODUCT_HYPOTHESIS.md).

`npm run check` runs typechecking, architecture checks, and tests. The tests cover
process termination during SQLite commits, writer exclusion, lost acknowledgements,
restart, sibling budgets, cancellation races, and a CLI run across processes.
Hardware power loss and live model behavior have not been verified.

The protected `berry/` directory is read-only legacy reference. The new sources
neither import it nor invoke its build tools.
