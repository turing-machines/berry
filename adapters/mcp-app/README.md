# MCP Apps host profile

Berry hosts MCP Apps protocol 2026-01-26 using the official
`@modelcontextprotocol/ext-apps` 2.0.3 AppBridge. The browser peer in acceptance
uses the official App SDK from the same pinned release, packaged as a local
resource. The host is in `clients/app/src/platform/mcp-app.ts`; resource admission
is in `composition/ui-renderers.ts`. These are adapters over normal UI
publications, not new machine execution or authority types.

## Packaging and negotiation

Declare a native interface offer or publish with `format:"mcp-app"`. Its index
must name a packaged `ui://` resource with `text/html;profile=mcp-app`. Include
local JS/CSS resources beside it, including the App SDK if used. Ordinary
native actions select exact finite prepared exports, grants and allowances.
The receiving host pins renderer version `mcp-app-2026-01-26-v2`.

The web host uses the required host-owned sandbox proxy. AppBridge connects to
that isolated origin; sandbox-ready/resource-ready notifications initialize an
inner View. The proxy pins both parent window and origin and forwards only to its
own child. An inherited HTTP CSP plus a stricter processed inner CSP block
network, forms, workers and nested View frames. Removing the meta node cannot
relax an already applied CSP. No machine token enters either frame. Resource
HTML is limited to 48 KiB within the existing 64 KiB protocol message allowance;
larger JS/CSS assets remain separately packaged resources.

Optional authored `toolResult` requires an explicit `toolInput`; the bridge sends
input before result after initialization. Neither field asserts an actual machine
Tool execution. Result-only packages are rejected, not repaired with fake input.

The App initialization handshake negotiates serverTools, inline display and an
explicit empty network/media-permission policy. `tools/call` maps only to the
publication's actions; params.arguments is the native handler input. Native
outcomes produce standard MCP content/structuredContent/isError results. SDK
JSON-RPC identities remain transport identities; a host-generated mount scope
maps each call to one durable Berry outbox request.

No outer MCP server is fabricated. These native bundle publications already
supply the resource and permitted recipients. Importing an arbitrary remote
MCP server's catalog, credentials, tools or live resources remains a different
connection adapter. A bundle producer may package an MCP App's resources, but
its receiving native handler bindings must be explicit. The host does not
implicitly grant all tools named by an external server or UI.

A direct HTML index opens without fabricating an initiating Tool call or result.
To provide separate initial data, point the native offer's index at a packaged
`application/json` document:

```json
{"resourceUri":"ui://notes/index.html","toolInput":{"arguments":{"note":"Initial"}},"toolResult":{"content":[{"type":"text","text":"Initial data"}],"structuredContent":{"note":"Initial"}}}
```

`toolInput` and `toolResult` are optional; the latter is validated with the MCP
SDK schema. The host delivers provided data only after successful initialization,
using the standard notifications. Initial data is explicitly authored retained
content, not a receipt proving a machine Tool was executed. The same HTML template
can be packaged with different data without changing its code. The document is
limited to 64 KiB; missing resources and malformed data fail before publication.

## Authority and recovery

The host sends its selected theme and standard style variables through the SDK
host context, and updates that context without reconnecting the app. This is
presentation data, not Tool authority. The app remains responsible for consuming
the theme; the host does not rewrite arbitrary authored HTML or CSS.

The transport checks both the exact iframe window and its isolated origin;
sibling/parent windows and navigation away from that origin cannot invoke it.
Messages are bounded to 64 KiB, with at most 32 pending native bridge calls.
The iframe receives no owner token. Standard SDK dispatch validates protocol
methods. CSP forbids external connections, nested frames, forms and workers;
scripts/styles are packaged or inline. No remote CDN dependency is implicit.

No chat/message, model-context update, sampling, external links, resource reads,
file downloads, non-inline display, camera/microphone/geolocation, trusted approval
or tasks capability is advertised. Such requests cannot become ambient work.
Only the current source's declared actions are callable, regardless of SDK names.

The existing outbox retains input before dispatch. Same RPC ID within one mount
uses the same request ID and different input is refused. A remount has a fresh
transport scope, so recovering an old uncertain effect uses Berry's retained
Recover action, not a fresh app call after reload. View closure and SDK timeout
end observation, not accepted work. Teardown is bounded and the bridge closes.
MCP Apps has no acknowledgement of result consumption in this profile: the owner
acknowledges retained final receipts in Berry rather than the host guessing that
postMessage meant the result was read. An abandoned outbox eventually refuses new
entries at the existing finite capacity instead of forgetting uncertain effects.

## Evidence

`tests/mcp-app.test.ts` checks packaged resource admission, CSP and ordinary native
grants. `npm run test:mcp-app:ui` connects official App ↔ AppBridge in the exported
client, calls a real native handler, checks capability/refusal boundaries and
loses an accepted response before restarting the browser and recovering one effect.
Build the client with `npm run client:build` first.

Primary references: [versioned MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
[official AppBridge](https://apps.extensions.modelcontextprotocol.io/api/classes/app-bridge.AppBridge.html).
