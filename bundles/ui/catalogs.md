---
name: ui.catalogs
description: Compose installed component catalogs without writing frontend code or creating another agent.
---
Read ONE selected catalog guide with the ordinary load Tool at the exact address
in show_ui's description. It contains names, props, events, version, limits and
the document schema. Do not load component schemas one by one. A component
event name, a renderer action, and a bound machine action are different fields.

For rich forms, tables, cards and tabs the normal host provides json-render with
shadcn/ui components. Ordinary generated conversation UI uses its documented
inline response format: a short explanation and a spec fence of JSONL patches.
No show_ui call is needed for that response. Streaming previews are inert;
the completed valid response receives source-bound actions. An inline action
names an already granted Tool and permits one submission. For explicit action
allowances, prepared handlers or a replacement revision, use:
show_ui({format:"json-render",title:"Short title",fallback:"Plain-text equivalent",
document:{catalogId,catalogVersion,spec:{root,elements,state}},actions:[]}).
Use initialized local state, data bindings and events. One call validates, retains
and emits the UI. No JSON serialization, resource URIs, workspace files, service,
agent build. Do not present protocol documentation to
the user. A composition may return this same structured document for independent review;
after acceptance its coordinator calls show_ui. There is no separate UI publication Tool.

Compose a compact interface suited to its placement. A question with answer
choices uses request_user_input. An interactive form may bind an existing granted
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
