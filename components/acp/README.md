# ACP discovery foundation

`discovery.ts` performs bounded, passive observation in one host execution scope.
Its trusted caller supplies supported command names and explicit absolute search
directories. It never executes candidates, reads credential files, searches
recursively, imports a module, or downloads an adapter.

Workspace-local entries, relative paths and physical workspace aliases are
excluded. Windows observation accepts local drive-qualified paths, not a
drive-relative path or automatic network-share traversal. Different paths and
symlinks remain distinct candidates. Limits and inaccessible locations are
reported; an incomplete search cannot establish that a runtime is absent.

After selection, `inspectRuntime` revalidates the observation and hashes the
entrypoint bytes through a checked file handle. This is not an attestation of
the dependency tree, a sandbox, a protocol handshake, an installation receipt or
permission to execute. A changed candidate requires a new review.

The detector is an internal first step of H1. It is not registered as a default
component, exposed as an agent, or connected to an automatic installer yet.
`tests/runtime-discovery.test.ts` exercises Linux filesystem boundaries and a
sentinel executable that must never run. It does not qualify Windows discovery,
native authentication, ACP session behavior or reviewed adoption.

The authoritative rollout is [External harnesses](../../docs/EXTERNAL_HARNESSES.md#r13-proposed-implementation-gates).
The next integration must use the official ACP SDK and existing Computer,
Components, Installations, State/History, Control and client presentation owners.
