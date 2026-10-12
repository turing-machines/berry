---
name: ui.a2ui
description: Author the supported declarative A2UI forms profile from the installed component catalog.
---
Read the installed catalog index from machine.ui.publish's load address first. Additional
A2UI catalogs are host-installed schema/renderer pairs; use only one listed by
this machine. Call machine.ui.publish with format:"a2ui", title, fallback, actions and
document: an array of complete protocol messages. Do not serialize JSONL or
create resources first. The agreed catalog is exactly `urn:berry:a2ui:forms:1`,
not the upstream Basic Catalog. Protocol messages in the document array:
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

Component names and parameters come from the installed catalog schemas read
through load. For the Berry forms profile, labels/text accept literal strings or
absolute data paths. Event context values are primitive literals or paths.
Functions, templates, remote assets, extra component properties, rich markup and
secret fields are rejected. Keep one complete surface, root ID
`root`, at most 256 components/messages, 256 KiB and depth 32. Edit a retained
form by publishing/revising its packaged document; there is no live feed.
The renderer supplies explicit draft Save/Load and pending-action recovery.
Arbitrary A2UI catalogs still require their own installed renderer.
