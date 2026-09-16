# Concrete adapters

Adapters implement ports owned by the machine, Memory, Model and World.
Composition supplies their configuration and dependencies; adapters never select
account policy or import private Cloud code.

| Directory | Owner |
| --- | --- |
| `storage/` | Graph bytes, selected heads, checkpoints, physical writer locks and erasure. |
| `computer/` | Host processes and workspace files; platform-specific execution. |
| `computer/docker/` | Optional container transport using the same Computer and Files ports. |
| `browser/` | Browser process, page controls and the shared CDP page protocol. |
| `resources/` | Physical executor I/O admission, telemetry and optional Linux disk/resource-pool observations. |
| `web/` | HTTP implementations of World search, retrieval and presentation ports. |
| `scheduling/` | Host event-loop yielding. |
| `transport/` | Bounded addressed control IPC for physical runtime hosts. |
| `models/` | Catalog, factory, concurrency, diagnostics and scripted execution. |
| `models/responses/` | Shared Responses transport, codec and default text dialect. |
| `models/minimax/` | MiniMax thinking-envelope interpretation. |
| `models/xiaomi/` | MiMo's JSON-text values: the host cuts a parameter of several declared types. |

The ModelFactory injects a concrete dialect into ResponsesModel. The codec uses
that dialect for visible generation and replay compatibility, preserving opaque
native continuation. Adding a vendor behavior belongs in its own adapter;
shared protocol code must not select or import vendor implementations.

The public `Modalities` value owns independent input/output sets. Every shipped
catalog entry declares them. `models/responses/responses-media.ts` intersects
that contract with wire support, renders supported native input, leaves other
formats as addressed file notices, and validates native output. Cloud narrows
the same contract to reviewed accounting dimensions before publishing runtime
configuration; it does not implement a second machine serializer.

`public.ts` is the external composition API. Runtime assets keep their source
relative paths in `dist`: the Python disk helper stays beside its TypeScript
adapter, and the CJS page protocol stays with browser adapters. Desktop packaging
copies that same page protocol. Cloud references the built OSS entry points.

`scripts/arch-check.ts` recursively checks these boundaries, including adapters
in nested directories. New adapters require an explicit import law.
# Link previews

`web/public-http.ts` owns anonymous public-network preview egress, including DNS
pinning and redirect validation. `web/link-previews.ts` implements the server's
presentation port with bounded HTML parsing, inert thumbnails and a small cache.
This policy applies to automatic previews; it does not replace the agent's
explicit `web_fetch` tool or change its network capabilities.
