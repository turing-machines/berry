# Berry language machine

Berry is a machine beneath agent compositions: configured resources, IO, and
common execution guarantees. The current implementation includes durable history,
Control, attached executions, finite Tools, YAML routines, a configured model
catalog, and Anthropic/OpenRouter text-generation adapters. Jev, external harnesses,
streaming, and the server are subsequent stages.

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

## Run a language routine

Set `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` in the process environment, then run:

```sh
npm start -- run /tmp/berry-language.sqlite "A language machine runs programs" --routine bundles/text/report.md
npm start -- inspect /tmp/berry-language.sqlite
npm start -- resume /tmp/berry-language.sqlite <execution-id> --routine bundles/text/report.md
```

The supplied routine chooses a configured text model, requests the word-count
Tool, and uses its result. [assemblies/models.yaml](assemblies/models.yaml) declares
the configured connections, supported settings, dated prices, and selection
preference. Only providers with supplied credentials are enabled. Pass
`--catalog <yaml-path>` to load another declaration. Explicit provider/model
selection in the routine takes precedence over capability-based selection.
Model requests are billable; the CLI bounds calls, steps, time,
and output tokens, not monetary spend. No automatic provider retries occur.
Use the same routine and connection declaration to resume unfinished work;
changing them cannot silently rebind a recorded execution.

## What is implemented

- Content-addressed immutable JSON values and an ordered atomic journal.
- One SQLite main file, exclusive ownership, recovery and integrity checks.
- Recorded program continuations, distinct calls, attached children, and pinned
  binding versions. Ordinary Tools return data without receiving all of History.
- Granted binding IDs, shared call/step allowances, concurrency, deadlines,
  cancellation, and one accepted terminal outcome per call.
- Dispatch recorded before effects. Uncertain external calls are not retried.
- Explicit composition, strict TypeScript, dependency/cycle checks, and bounded
  test concurrency. YAML frontmatter and model declarations use the pinned
  `yaml` parser. Anthropic uses its official SDK; OpenRouter uses the official
  OpenAI SDK with OpenRouter's base URL. SDK dependencies stay inside adapters.
- Native text routines with tool calls and attached routine calls, persisted
  model selection and requests, provider continuation, and schema-checked output.
- Historical execution inspection at a committed revision. Context-window
  editing, hot instruction changes, and media are not yet implemented.

This version runs trusted code. It cannot preempt synchronous JavaScript or
prove that a remote action stopped. Unresolved attempts after a process crash
retain capacity; an operator reconciliation API is not implemented yet.
The current machine API is for its trusted owner, not a multi-user access boundary.

## Design and verification

- [Implementation reference](docs/IMPLEMENTATION_REFERENCE.md): scope and stages.
- [Structure](docs/STRUCTURE.md): ownership and dependency directions.
- [History](docs/HISTORY.md): exact encoding, SQLite guarantees and limits.
- [Tools](docs/TOOLS.md): schemas, continuations, call and result contracts.
- [Model catalog](docs/MODEL_CATALOG.md): declarations, selection, settings, and pricing.
- [Manifesto](MANIFESTO.md) and [product hypothesis](PRODUCT_HYPOTHESIS.md).

`npm run check` runs typechecking, architecture checks, and tests. The tests cover
process termination during SQLite commits, writer exclusion, lost acknowledgements,
restart, sibling budgets, cancellation races, and CLI runs across processes.
The native-routine witness uses the actual SDK, local HTTP, a real Tool, SQLite,
and two processes. Adapter tests check cancellation, single attempts, provider
continuation, and image-part preservation at the SDK transport boundary; native
media input is not yet available. Hardware power loss and live model quality
have not been verified. The attempted Anthropic live run was rejected for
insufficient credit; no OpenRouter key was available for live inference.

The protected `berry/` directory is read-only legacy reference. The new sources
neither import it nor invoke its build tools.
