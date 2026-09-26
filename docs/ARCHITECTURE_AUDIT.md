# Architecture audit: ownership, SSOT and utility boundaries

Date: 2026-09-26. Baseline: `7dc3e46a`.
Status: the corrections below are implemented and verified.

The audit follows [Structure](STRUCTURE.md), [Tools](TOOLS.md),
[Assembly](ASSEMBLY.md), and the OOP plus procedural rule in [AGENTS.md](../AGENTS.md).
It evaluates explicit owners, dependency direction, duplicate laws and contract
drift. It is not a claim that an architecture is universally optimal or that all
possible defects have been excluded.

## Findings and corrections

| Finding at the baseline | Consequence | Implemented correction |
|---|---|---|
| `adapters/code/javascript.ts` exported a mutable process-global runtime. Assembly and development imported it directly. | Otherwise separate machines shared a worker, admission capacity and pending-failure domain. Host cleanup did not own it. | `components()` creates a `JavaScript` instance. Hosts inject it into assembly/development loaders and await its close. Closing rejects pending work, joins termination and rejects new work. |
| The host transport imported the evaluator just to obtain limits/version. The evaluator initialized QuickJS at module load. | Importing host composition initialized a guest engine outside the evaluation worker. | `adapters/code/limits.ts` owns evaluation settings and identity without importing QuickJS. Only the evaluator initializes the engine. |
| The native code compiler contract lived in the generic Step module, and its source byte limit was repeated in parser and adapter. | Native-format concerns leaked into the execution contract; the duplicated bound could drift. | `routines/code.ts` owns `CodeRuntime` and its byte allowance. Control retains only Step/Binding contracts. |
| Three authoring readers repeated YAML parser options. An explicit YAML 1.1 directive could override the advertised 1.2 policy (`yes` became a boolean). | Configuration meaning could differ from the documented authoring contract. | `utils/yaml.ts` owns one parser policy, including rejection of an explicit non-1.2 version. Routine, assembly and catalog readers retain their own field validation. |
| Object guards and exact-key comparisons were repeated across readers. Some compared comma-joined field lists. | Duplicate mechanisms invited drift; joining field names loses key identity. | `utils/object.ts` provides guards and comparison by actual keys. Tests cover delimiter collisions and inherited keys. Domain field sets remain beside their readers. |
| Stable name ordering was repeated in composition snapshots, installations and filesystem enumeration. | Replacing one copy with locale-dependent ordering could change content identity or listing order. | `utils/string.ts` provides the shared lexical comparator. Canonical memory encoding remains self-contained in its existing owner. |
| Assembly reimplemented the configured-binding validation already owned by `Bindings`. | The two admission paths could acquire different definition/port checks. | Assembly validates through `Bindings` before its entry and permission checks. |
| Runtime composition imported the entire source compiler to resolve authored call names. | Name resolution pulled a compilation/parser dependency into the composition path. | `routines/names.ts` holds the shared native resolution law. Both compiler and composer use it. It is domain code, not a generic utility. |
| `STRUCTURE.md` still described the native loader as instruction-only and source discovery as shallow. | The architectural map contradicted delivered code routines and recursive loading. | Updated implemented responsibilities, code runtime ownership and utility dependency rules in the governing documents. |

## Utility boundary

There are three concern-specific modules: object shape, string ordering and YAML
parsing. They expose functions rather than static-only utility classes. The
TypeScript handbook explicitly illustrates an "Unnecessary \"static\" class";
its alternatives are a function or a regular object.
[TypeScript handbook](https://www.typescriptlang.org/docs/handbook/2/classes.html#why-no-static-classes)

`scripts/architecture.ts` checks utilities as part of the source graph. They
cannot import machine, routine, adapter or application code. The YAML dependency
is allowed only in its utility module, and only authoring layers may consume
that module. Core code can consume the pure object/string modules. Utilities
cannot introduce ambient time, randomness or IO into the machine.

`stringKeys` means scalar mapping keys become strings; non-scalar keys fail.
`maxAliasCount: 0` disallows aliases. Duplicate keys and parser warnings also
fail. The common reader adds the explicit YAML 1.2 requirement; callers perform
domain validation and immutable admission.
[YAML parser options](https://eemeli.org/yaml/#parse-options)

The test runner, TypeScript project and desktop runtime packaging include the new
directory. There is no utility barrel, service locator, base class or new package
dependency.

## Owners and abstractions retained

| Owner | Why it remains separate |
|---|---|
| `Memory` and its canonical encoder | Immutable values, content identity and graph integrity are a component contract. Encoding is also the guest's exact lossless serialization law. Moving it into miscellaneous JSON helpers would obscure that owner. |
| `History` | Owns accepted facts and atomic durable admission. Execution and installation projections do not become independent persistent registries. |
| `Control` and `Execution` | Control owns scheduling, budgets and cross-execution transitions; Execution owns a retained execution view and its transition rules. Splitting Control solely by file size would not establish a new invariant. |
| `Bindings` and `Installations` | Bindings owns configured callable identities. Installations projects accepted content and rebinds it under the receiving machine's resources. Their prepared publications are tied to admission, not alternative journals. |
| `Machine` | A deliberately narrow public facade for clients and development Tools. Removing its delegation would expose mutable execution machinery to those consumers. |
| SQLite and JavaScript workers | A lost storage acknowledgement requires journal reconciliation; failed pure computation can be discarded and retried under Control. Their different lifecycle guarantees do not justify a shared generic worker manager. |

Node documents that `Worker.terminate()` returns a promise fulfilled on exit.
The runtime's explicit close joins that operation instead of merely requesting
termination. [Node 24 workers](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html#workerterminate)

## Verification and limits

- `npm run check`: both TypeScript projects, architecture checks for 97 source
  files, and 298 passing tests. Output: `/tmp/berry-audit-check.log`.
- Focused tests include independent runtime owners, close during a pending
  computation, refusal after close, a surviving second host, absence of a
  supplied runtime, strict YAML and exact field comparisons.
- An isolated copy at `/tmp/berry-audit-mutation-_zmnon_q` first passed the
  architecture check. Restoring a shared runtime and comma-joined key comparison
  then made their two witnesses fail. Adding a utility import from machine code
  made the architecture check fail. The working tree was not mutated for these
  checks; failure logs remain in that copy.
- A pre-refactor live-run history restored and reopened under the new code:
  14 executions, four installations and 121,178 exported bytes remained
  identical. Terminal results were read without model calls. The witness is
  `/tmp/berry-audit-history.ts`; restored state is under
  `/tmp/berry-audit-history-eIdSTY`.
- A separate CLI process built a code composition, removed its source files,
  loaded the bundle, called its code dependency and exited with `OWNED RUNTIME`.
  Artifacts: `/tmp/berry-audit-cli-ape4vrd5`.

Existing v1 markers, runtime identity, dependency versions and canonical encoding
were preserved. User history and the protected legacy tree were not changed.
YAML 1.1 declarations are deliberately rejected to enforce the existing 1.2
contract. No paid model or scalability benchmark was run for this refactor.

The automatic dependency check covers backend/native TypeScript and the shared
graphical client. Electron `.mjs` files and tooling are outside that import-graph
check. A packaged desktop build and mobile acceptance were not performed here;
the change updates backend packaging inputs, not the graphical interface.
These boundaries must not be reported as broader verification.

## Recovery follow-up

The two subsequent reliability blockers are now addressed through the existing
owners. Control journals explicit owner reconciliation of an unresolved attempt;
Installations observes compatibility per accepted installation. Neither adds a
second journal, replaces accepted outcomes, or substitutes new bindings for old
work. Contracts are in [Tools](TOOLS.md#recorded-events-and-outcomes) and
[Development](DEVELOPMENT.md#persistence-and-reopening).

Verification on 2026-09-26:

- Final `npm run check`: 306 passing tests, both TypeScript projects, and 97
  source files passing dependency and cycle checks. Log:
  `/tmp/berry-recovery-check-final.log`.
- Recovery witnesses cover lost acknowledgement, capacity one, duplicate owner
  decisions, failed publication, live-work rejection, and exact history replay.
  Installation witnesses cover missing/changed resources, withdrawn grants,
  unavailable JavaScript, independent healthy work, and resource restoration.
- Three isolated mutations were detected: retaining reconciled capacity,
  restoring whole-machine rejection for one unavailable installation, and
  allowing a revoked installation's already planned Tool to dispatch. The last
  mutation caused an actual extra controlled effect. Reports:
  `/tmp/berry-recovery-mutation-yKgQM9/witness.log` and `revoked-witness.log`.
- Separate CLI processes restored real SQLite history, reconciled a call,
  repeated the same decision with byte-identical exports, and completed new work
  with concurrency one. The old call remained unknown. Report:
  `/tmp/berry-recovery-live-zA5gi1/report.json`.
- Full Windows build and delivery replaced 12,348 distribution files in
  `C:\Berry`. Hashes of the installed executable, renderer archive, Node runtime,
  and recovery sources matched the staged distribution. Metro now includes
  `utils/`; the first build exposed its omission after the utility refactor.
- Installed Windows UI acceptance passed with a visible disabled unavailable
  agent and two healthy conversations, separate drafts, stop/continue and reload.
  Report and screenshots: `/tmp/berry-agents-ui-bCBjhp/`.
- The installed Windows Node and backend exercised a lost SQLite dispatch
  acknowledgement, explicit reconciliation, fresh successful work and reopening.
  Exactly one actual Tool effect occurred; the earlier call remained unknown.
  Report: `%LOCALAPPDATA%\Temp\berry-recovery-packaged-1uM1DM\report.json`.

One intermediate full run had a child CLI process exit without an exit code;
its cause was not captured. The final full run after desktop delivery passed.
The witness now reports child errors and termination signals for diagnosis.

Provider-specific automatic reconciliation, hot resource reconfiguration and
mobile acceptance remain outside this change. No paid model or storage stress
run was added. Existing v1 markers and user history were preserved.
