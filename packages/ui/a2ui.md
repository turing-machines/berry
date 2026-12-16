---
name: ui.a2ui
description: Author the supported declarative A2UI forms profile from the installed component catalog.
---
When granted `ui_publish`, pass the protocol messages directly as an array of
objects in `document`. For a packaged JSONL file, select it with
`resource: {installation, export, index}` from a directory export instead.
This complete tool input publishes a locally editable form:
```json
{
  "format": "a2ui",
  "title": "Reading notes",
  "fallback": "Add a note and mark it as reviewed.",
  "actions": [],
  "document": [
    {"version":"v0.9.1","createSurface":{"surfaceId":"form","catalogId":"urn:berry:a2ui:forms:1"}},
    {"version":"v0.9.1","updateComponents":{"surfaceId":"form","components":[
      {"id":"root","component":"Column","children":["note","reviewed"]},
      {"id":"note","component":"TextField","label":"Note","value":{"path":"/note"}},
      {"id":"reviewed","component":"CheckBox","label":"Reviewed","value":{"path":"/reviewed"}}
    ]}},
    {"version":"v0.9.1","updateDataModel":{"surfaceId":"form","value":{"note":"","reviewed":false}}}
  ]
}
```
Use an empty action list for local edits. Add a Button only when the host has
granted its handler. For example, bind the Button's `action.event.name` to
`save` and declare `[{"name":"save","entry":"save_note","uses":1}]` when
`save_note` is available. Its input is
`{message:{version:"v0.9.1",action:{name,surfaceId,sourceComponentId,timestamp,
context}},metadata:{}}`; validate and use `input.message.action.context.note`.
`sendDataModel:true` on creation additionally includes the current model under
`metadata.a2uiClientDataModel.surfaces[surfaceId]`. These wire IDs confer no
authority. Domain persistence belongs to the handler, not the form's local data.

Component names and parameters come from the selected catalog's schemas.
For the Berry forms profile, labels/text accept literal strings or
absolute data paths. Event context values are primitive literals or paths.
Functions, templates, remote assets, extra component properties, rich markup and
secret fields are rejected. Keep one complete surface, root ID
`root`, at most 256 components/messages, 256 KiB and depth 32. Edit a retained
form by publishing/revising its packaged document; there is no live feed.
Field edits are local to the open form until submitted. On submission the
selected handler receives the event under the original session grant.
