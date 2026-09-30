---
name: gen_ui
description: Create, publish and revise interactive UI in conversation or graphical views, with durable data, bounded actions and HTML/A2UI/MCP App profiles.
---
Use the machine's UI subsystem from the existing agent. A UI document is content;
creating or displaying it requires no new agent build, preparation, installation
or standalone service. The caller's supplied Tools and grants determine which
operations are available. Reading these instructions grants no capabilities.

For a self-contained interactive component, use HTML with CSS and JavaScript:
publish_ui({title:"Example",fallback:"Interactive example",index:"file:///index.html",
  resources:[{uri:"file:///index.html",mimeType:"text/html",text:"<html>...</html>"}],
  actions:[]})
Publication returns an exact {surface,revision} receipt. Follow the calling
composition’s delivery policy: present_ui needs an explicitly forwarded output
port; a development coordinator may instead deliver returned references after
review. Use the exact receipt. Keep ordinary responses as text; printing HTML or JSON is
not displaying a component. Use intrinsic content height, not viewport-sized CSS.
Local UI editing, filtering and calculations can run in the isolated document.

Resources may also come from an existing prepared root instead of the resources
array. Each action selects either an already granted Tool by tool, or an existing
finite prepared export by root and entry; action root may default to the prepared
document root. A prepared root does not grant its handler's permissions to the
publisher. No action is routed to the currently selected conversation. Use
previous:{surface,revision} to replace an owned publication. retire_ui refuses
new actions without cancelling accepted work or deleting its data.

When the component needs machine capabilities, explicitly bind only the Tools
it needs in publish_ui.actions. For example:
{name:"load",tool:"get_instance_state",access:{state:"instance"},uses:128,
 limits:{calls:1,steps:3,concurrency:1,timeout:30000}}
{name:"save",tool:"set_instance_state",access:{state:"instance"},uses:128,
 limits:{calls:1,steps:3,concurrency:1,timeout:30000}}
These actions invoke already available machine capabilities, not new agents.
Their input is exactly the Tool input. load takes {key}; save takes
{key,version,value}, using the version returned by the preceding load/save.
Choose an application-specific key. Instance State is durable across reopening;
localStorage and UI drafts are not a substitute for saved application records.

Load <script src="api/client.js"></script> for the berryUI bridge. Submit with
berryUI.submit(action,input,requestId); this returns a delivery receipt. Poll
berryUI.inspect(requestId) until outcome or refusal, and check outcome.status
before displaying success: success is exactly outcome.status === "completed";
other terminal statuses are failures, not "ok" or "success" aliases. The Tool
result is outcome.content. A minimal result loop is:
const receipt = await berryUI.submit(action, input, requestId);
if (receipt.refused) throw Error(receipt.refused);
for (;;) {
  const result = await berryUI.inspect(requestId);
  if (result.refused) throw Error(result.refused);
  if (result.outcome) {
    await berryUI.acknowledge(requestId);
    if (result.outcome.status !== "completed") throw Error(JSON.stringify(result.outcome.content));
    return result.outcome.content;
  }
  await new Promise(resolve => setTimeout(resolve, 100));
}
Acknowledge an observed terminal result with berryUI.acknowledge(requestId). On uncertain
transport, inspect/retry that same request ID; never issue a fresh save blindly.
The bridge exposes only the explicitly bound actions, not arbitrary Tool calls.

The same publication can be shown in conversation or a graphical view. HTML,
A2UI and MCP Apps are renderer profiles, not agent types. A2UI requires the exact
supported v0.9.1 forms catalog and passes its complete action envelope to a bound
handler; do not guess its schema or treat that envelope as generic State input.
For an ordinary request for examples or an interactive list, prefer direct HTML.

For recoverable surface actions include `<script src="api/client.js"></script>`.
It supplies `berryUI.pending()`, `submit(action,input,requestId)`, `retry(requestId)`,
`inspect(requestId)` and `acknowledge(requestId)`. Allocate a UUID for each new
intent. The enclosing Berry client retains the exact source/action/input/ID before
sending; a lost response remains pending after browser restart or remount in the
same client profile and origin. Offer recovery of pending requests on reopening;
never generate replacement IDs or automatically submit on replay. `submit`/`retry`
return `{interactionId,executionId}` or `{refused}`; `inspect` returns the recorded
outcome (null while running), or the retained refusal. Show the actual result,
then acknowledge it. Only terminal results or known refusals can be acknowledged;
HTTP/bridge failures are not refusals. Accepted work survives closing the UI.

The bridge is restricted to this publication's declared actions and saved
requests. It has no machine credentials, arbitrary target selection or approval
authority. Berry also displays pending actions outside the HTML, including for a
historical revision that cannot be mounted. Direct `api/calls/name` and
`api/executions/interactionId` HTTP remain available, but bypass the client outbox:
the caller then owns retention and recovery of IDs. This SDK applies to published
surfaces; ordinary `serve` sites keep their own contract. Offline unsent requests and local DOM state stay client-owned. Explicit machine
drafts and accepted action discovery are available separately, as described below.
Use machine state or managed backend files for application records.

For a graphical interface offered by an installed composition, declare it during
`build_agent` with `interfaces:[{name:"diary",title:"My diary",fallback:"Read and
save entries",format:"html",index:"file:///index.html",entry:"assistant",
actions:[{name:"save",entry:"save_entry",uses:128,
limits:{calls:16,steps:48,concurrency:1,timeout:30000}}]}]`.
The optional `entry` associates this offer with a public agent export; omit it
for an independent graphical interface. Its agent export can also declare
`conversation:true`. Every action recipient must be a finite public export in
the same composition. Pack the HTML and its dependencies as resources. A static
interface can have `sources:[]`, no entry and `actions:[]`; do not create a dummy
routine to make its graphical view appear. Preparation validates these contracts
under receiving-machine grants. Selected installations' offers appear in Agents;
preparation, listing and opening graphics do not run the associated agent. Without `scope`, this
association does not select a live instance or its conversation. To offer UI for
an existing instance, add `scope:"instance"` alongside `entry`. The shared client
then opens it from that specific instance, with its exact prepared root; opening
does not create another agent or deliver a chat message. Two instances receive
different surfaces, and each keeps its old root after installation changes.

For data shared by one conversation and its attached graphical handlers, use
`get_instance_state({key})` and `set_instance_state({key,version,value})`. Declare
these Tools in handlers and requirements and set `access:{state:"instance"}` on
the relevant UI actions. The machine selects the namespace from accepted call
provenance. No instance ID or namespace is accepted in arguments. The same key
in another instance is different state. Shared get_state/set_state remain useful
when sharing is intended; prefix naming is not privacy. Host file/process grants
remain separate. `get_instance_context({})` is still available for stable
`{instanceId}` and, under attached actions, `source` provenance.

To send a graphical action to this instance's input, declare
`access:{input:"instance"}` and a finite handler using
`send_instance_input({content: ...})`. The associated agent must have an input
port. The Tool continues that retained instance when supported, deduplicates
its message across successors and returns `{executionId,sequence}`. This is an
input-delivery receipt, not the agent's reply or completion. No page-provided
recipient and no ambient selected chat are used.

To replace the document from an action, declare
`access:{publication:"document"}` and grant `revise_ui`. Call it with
`{resources,index,title,fallback}` (or a prepared root instead of resources);
its source is selected from the admitted action.
An optional `source` must match that exact revision, including on retries.
Optional `format` selects a host-installed renderer; default is HTML. The
replacement may supply resources directly or reuse a prepared resource root.
Stale source revisions fail.
Recipients, permissions, attachment and already-spent action uses survive the
replacement; this is not publication ownership or permission to renew authority.
Combine these access fields only when the handler actually needs each capability.
The owner resource has explicit `renew_actions` for a new finite allowance;
the HTML bridge cannot call it. Closing UI does not cancel work.

The SDK also provides `readDraft(name)` and `writeDraft(name,version,value)` for
small durable form drafts of this exact surface revision (32 keys, 64 KiB each).
Read the version, then save; a conflict requires rereading and a decision, not
blind overwrite. Retired/replaced drafts remain readable and become read-only.
Use `interactions(after?)` to discover accepted actions from another authorized
client and `inspectInteraction(interactionId)` to observe their results. These
are distinct from `pending()`, which contains this client's local delivery
outbox. Loading a draft or listing interactions does not submit work. Drafts
are ordinary retained JSON, never credentials, privileged approvals or a domain
database. Only data that reached the machine is available on another device.

HTML and a finite A2UI forms profile are shipped renderers. Other declared
formats require an installed host renderer; unsupported offers show an explicit
unavailable reason. Renderers receive packaged bytes, never additional authority.

For declarative forms use `format:"a2ui"`, `index:"file:///form.jsonl"`, and a
packaged `application/jsonl` resource (one message per line). The agreed catalog
is exactly `urn:berry:a2ui:forms:1`, not the upstream Basic Catalog. Example:
```jsonl
{"version":"v0.9.1","createSurface":{"surfaceId":"form","catalogId":"urn:berry:a2ui:forms:1"}}
{"version":"v0.9.1","updateComponents":{"surfaceId":"form","components":[{"id":"root","component":"Column","children":["note","save"]},{"id":"note","component":"TextField","label":"Note","value":{"path":"/note"}},{"id":"save","component":"Button","child":"label","action":{"event":{"name":"save","context":{"note":{"path":"/note"}}}}},{"id":"label","component":"Text","text":"Save"}]}}
{"version":"v0.9.1","updateDataModel":{"surfaceId":"form","value":{"note":""}}}
```
Declare the ordinary `save` finite handler in `actions`. Its input is
`{message:{version:"v0.9.1",action:{name,surfaceId,sourceComponentId,timestamp,
context}},metadata:{}}`; validate and use `input.message.action.context.note`.
`sendDataModel:true` on creation additionally includes the current model under
`metadata.a2uiClientDataModel.surfaces[surfaceId]`. These wire IDs confer no
authority. Domain persistence belongs to the handler, not the form's local data.

Supported components: Text (`text`, optional `variant`: h1–h5/caption/body),
Column/Row (`children`: static IDs), Card (`child`), Divider, TextField (`label`,
writable `value:{path}`, optional `variant`: shortText/longText), CheckBox
(`label`, writable boolean `value:{path}`), Button (`child`: Text ID, `action`,
optional `variant`: default/primary/borderless). Labels/text accept literal
strings or absolute data paths. Event context values are primitive literals or
paths. Functions, templates, remote assets, extra component properties, rich
markup and secret fields are rejected. Keep one complete surface, root ID
`root`, at most 256 components/messages, 256 KiB and depth 32. Edit a retained
form by publishing/revising its packaged document; there is no live feed.
The renderer supplies explicit draft Save/Load and pending-action recovery.
Arbitrary A2UI catalogs still require their own installed renderer.

MCP Apps may use `format:"mcp-app"` with a packaged `ui://notes/index.html`
resource of MIME `text/html;profile=mcp-app`. Package the official App SDK and
other assets locally: external network/CDN resources are not granted. After
`App.connect()`, `callServerTool({name:"save",arguments:{...}})` invokes only the
matching declared native UI action. Its input schema must accept that object.
The host negotiates inline display and serverTools only; no ambient chat/context,
sampling, external resources or privileged permissions. Use Berry's retained
Recover action for an uncertain previous call instead of issuing another effect
on reload. Standalone opening does not invent an initiating tool result. To supply explicit
initial data separately from HTML, index a packaged `application/json` resource
with `{resourceUri:"ui://notes/index.html",toolInput:{arguments:{...}},
toolResult:{content:[{type:"text",text:"..."}],structuredContent:{...}}}`.
Both data fields are optional; provided data is delivered after initialization.
This is retained authored data, not proof of a machine Tool execution.

Trusted external frontends can use AG-UI at `/resources/ag-ui/events`, authenticated
through the owner's connection. Select a finite public export using
`forwardedProps.target`; that export receives the complete RunAgentInput as its
argument and owns its turn policy. Client state/context are input data, not State
write authority. Nonempty client tools/interrupt resumption are not negotiated.
Keep target/threadId/runId and the full input identical for retry; disconnection
does not cancel accepted work. Never copy an owner bearer token into an authored
page: its native interactions use publication-bound actions instead.
