# Concrete adapters

Adapters implement ports owned by the machine, Memory, Model and World.
Composition supplies their configuration and dependencies; adapters never select
account policy or import private Cloud code.

| Directory | Owner |
| --- | --- |
| `storage/` | Graph bytes, selected heads, checkpoints and physical erasure. |
| `computer/` | Host processes and workspace files; platform-specific execution. |
| `computer/docker/` | Optional container transport using the same Computer and Files ports. |
| `browser/` | Browser process, page controls and the shared CDP page protocol. |
| `resources/` | Optional Linux disk and resource-pool observations. |
| `web/` | HTTP search and retrieval tools. |
| `scheduling/` | Host event-loop yielding. |
| `models/` | Catalog, factory, concurrency, diagnostics and scripted execution. |
| `models/responses/` | Shared Responses transport, codec and default text dialect. |
| `models/minimax/` | MiniMax thinking-envelope interpretation. |

The ModelFactory injects a concrete dialect into ResponsesModel. The codec uses
that dialect for visible generation and replay compatibility, preserving opaque
native continuation. Adding a vendor behavior belongs in its own adapter;
shared protocol code must not select or import vendor implementations.

`public.ts` is the external composition API. Runtime assets keep their source
relative paths in `dist`: the Python disk helper stays beside its TypeScript
adapter, and the CJS page protocol stays with browser adapters. Desktop packaging
copies that same page protocol. Cloud references the built OSS entry points.

`scripts/arch-check.ts` recursively checks these boundaries, including adapters
in nested directories. New adapters require an explicit import law.
