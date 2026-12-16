# Kill drift: one owner, one path (top priority)

Read [development-iteration](.agents/skills/development-iteration/SKILL.md) before changing Berry. Trace the behavior from its entry point to its owner. Replace superseded paths, callers and tests together. Preserve user data and the [public runtime contract](docs/content/sessions.md#frozen-runtime-contract).

## Current product and stage scope

This checkout ships the Runtime, CLI, SDKs, selected packages and documentation. Berry UI supplies shared presentation. Local development works with the public repositories. The CLI supports local and self-hosted runtimes. Berry Cloud is unavailable (TBA).

## Project map

The [runtime](runtime/README.md) owns execution, [hosts](host/README.md) select resources, [adapters](adapters/README.md) implement them (including [runners](adapters/runners/)), and [packages](packages/README.md) distribute named directories and archives. The [server](server/) exposes the runtime API. See [examples](examples/README.md) and [guides](docs/README.md) for complete workflows.

## Runtime placement (top priority)

One engine serves local and hosted runtimes. Package and presentation versions stay at 1 until explicitly changed. Keep content identities, vendor versions and state revisions independent. Changes to [operator paths](adapters/discovery/berry-directories.ts) require explicit approval and [platform checks](tests/operator-layout.test.ts).

## Local development and deployment (top priority)

Use isolated local state and changed-file verification. Prebuilt dependencies are supported. CI owns container image builds. Publication and deployment require maintainer authorization.

## Main is the trunk (top priority)

Start a worktree and branch from main. Commit verified changes with an imperative subject and a body explaining why. Resolve conflicts on the topic branch, then integrate with `git merge --ff-only` while preserving concurrent edits. Releases use an integrated, identified revision.

## Focused verification

Install the [pinned toolchain and dependencies](CONTRIBUTING.md). For code changes, run the affected checks from the repository root.

```sh
npm run check -- --plan --changed
npm run check -- --changed
```

Run full suites in CI. Use [test design](tests/AGENTS.md) to choose local coverage and the [evaluation harness](evals/README.md) for scenarios. Retain failing receipts. For prose, review the diff and verify the affected links. Markdown routines, assets and fixtures follow their reader’s checks.

## Workload and test isolation

The workload guard owns admission and [limits.json](evals/host/limits.json) owns concurrency. Isolate profiles, History, workspaces and accounts. Retain leases for shared devices and writers. Bound waits and retries.

## Product delivery

[Release tooling](scripts/AGENTS.md) describes package, update and CI entry points.

## Architecture and implementation

Give each decision one owner. Put each concrete entity in a named module with its state, commands and lifetime. Validate and commit coupled changes together. Follow the [engine and host boundary](runtime/README.md#runtime-host-adapters-and-packages). Keep operator policy in the host and provider protocols in adapters. Run the architecture check when moving responsibilities.

### Diagnostics at execution boundaries

Use the [shared logger](utils/log.ts) at admission, dispatch, wait, resumption and release. Correlate runtime, session, thread and call IDs. Record bounded durations, outcomes and refusals. Keep credentials and payloads out of diagnostics.

## Toolchain and content

Use the pinned Node version, ESM and erasable TypeScript with explicit relative backend imports. Write repo text in English. Update [guides](docs/README.md) alongside behavior and generate references from their source contracts.
