---
name: ui.catalogs
description: Compose installed component catalogs without writing frontend code or creating another agent.
---
Read ONE selected catalog guide with the ordinary load Tool at the exact address
in machine.ui.publish's description. It contains names, props, events, version, limits and
the document schema. Do not load component schemas one by one. A component
event name, a renderer action, and a bound machine action are different fields.

For rich forms, tables, cards and tabs the normal host provides json-render with
shadcn/ui components. Publish requested components through machine.ui.publish so document
validation returns to you before the final answer. Correct a refused document
using the recorded diagnostic, then inspect its successful publication receipt:
machine.ui.publish({format:"json-render",title:"Short title",fallback:"Plain-text equivalent",
document:{catalogId,catalogVersion,spec:{root,elements,state}},actions:[]}).
Use initialized local state, data bindings and events. One call validates, retains
and emits the UI. No JSON serialization, resource URIs, workspace files, service,
agent build. Do not present protocol documentation to
the user. A composition may return this same structured document for independent review;
after acceptance its coordinator calls machine.ui.publish. There is no separate UI publication Tool.

The renderer also supports a conversational spec fence of JSONL patches. These
patches address only /root, /elements and /state. Catalog identity is captured by
the host: never patch /catalogId, /catalogVersion or an outer /spec. Those fields
belong to machine.ui.publish's document envelope. Inline previews are inert; a complete valid
response receives source-bound actions. Never emit inline patches and call machine.ui.publish
for the same card. Use machine.ui.publish for requested controls so validation is observable
to you instead of first failing in the user's renderer.

For a Tool loaded on demand, load_tool({id:"machine.ui.publish",output:true}) connects its
publications to the same conversation. The catalog and validator are shared with
inline responses. To update an existing owned card, load machine.ui.inspect and inspect
its current source, then call machine.ui.publish with previous set to that exact revision.
machine.ui.inspect also reads accepted action inputs and outcomes; it does not execute
them or read unsent field edits. Stale replacement refuses instead of overwriting.
To let the user send a form to you, bind machine.instance.send with
access:{input:"instance"}; submit {content: ...} to that action. The original
conversation receives this input once. Local state editing does not call you.
Direct domain actions return their own result without requiring inference.

Compose a compact interface suited to its placement. A question with answer
choices uses machine.user.request. An interactive form may bind an existing granted
Tool or prepared handler. Local field editing is not an accepted action. Save
domain data through a bound action; drafts preserve only local form state.
State writes compare versions. A fixed version is a one-time write, not a
reusable Save operation. Use a pre-existing handler for read/modify/write flows,
or report the bounded operation honestly and let the agent read and republish
with the current version. Never silently overwrite concurrent edits.

For conversation Tool permissions, use the installed AgentPermissions component
when its schema is present. It is a trusted platform control: the model proposes
context and exact Tool IDs, while the user changes their own access through the
host. Do not attach a grant action or substitute a generic form, State write or
HTML script. The component displays whether the selection is applied or pending
the current response; it does not start another operation merely on selection.

Reading a catalog does not install code or grant Tools. If a component is absent,
compose supported ones or use the separately loaded ui.html instructions for a
custom interface. Do not silently claim an unsupported catalog works.
