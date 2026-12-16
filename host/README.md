# Berry Host

A host opens one runtime, connects its configured resources and closes them
when execution ends. Local and managed hosts use the same engine. The engine
admits calls and records their outcomes.

| Entry point | Responsibility |
| --- | --- |
| [Host.open](host.ts) | Start the engine with the extensions supplied by the caller. |
| [RuntimeHost](runtime-host.ts) | Coordinate `PackageStore`, `PackageRegistry`, `RunnerRegistry`, `SessionResolver`, and `Control`. |
| [Local runtime](local-runtime.ts) | Assemble local workspace, commands, models, MCP, ACP and audio for CLI runs and server mode. |
| [PackageStore](package-store.ts) & [PackageRegistry](package-registry.ts) | Immutable canonical `sha256` package storage and deployment pointers outside session `History`. |
| [Runtime server](runtime-server.ts) | Serve the host through the runtime HTTP API and `/packages` endpoints. |
| [UIHost](ui/host.ts) | Admit UI publications and actions under the session’s grant. |

[Runtime boundaries](../runtime/README.md) · [Host configuration](host-configuration.ts) · [Session views](ui/session-views.ts)
