---
name: ui.actions
description: Submit session-bound actions, edit versioned drafts and replace publications.
---
Publish actions on the original session with `ui_publish`. An action names one
entry in the caller’s grant and its finite allowance. For example, declare
`actions: [{name:"save",entry:"save_note",uses:1}]` if the publisher can call
`save_note`. The handler owns application validation, State writes and its result.

Keep the surface and revision from publication. Use `ui_inspect({source})` to read
its current document, draft and accepted action inputs. To edit a draft, send
`ui_action({source,draft:{name,version,value}})` with the observed version.
For submission, send `ui_action({source,action:"save",input,draftVersion})`
under the original grant. Supply the current draft version when a draft exists.
Admission records the action and its selected entry. The calling composition
executes the admitted handler and reports its outcome. Reopening a view or
reading an accepted input does not establish that the handler succeeded.

Replace a document with `ui_publish({previous:source,format,title,fallback,document})`.
A stale revision or draft version is refused. Reread the document before editing
again. A session HTML view can send a message to its owning routine using a
relative POST to `api/calls/send` with `{input}`. The routine defines the
message shape and may call `ui_action`.
