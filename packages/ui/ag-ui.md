---
name: ui.ag_ui
description: Connect an authorized external frontend to the finite AG-UI export profile.
---
Trusted external frontends can use AG-UI at `/resources/ag-ui/events`, authenticated
through the owner's connection. Select a finite public export using
`forwardedProps.target`; that export receives the complete RunAgentInput as its
argument and owns its turn policy. Client state/context are input data, not State
write authority. Nonempty client tools/interrupt resumption are not negotiated.
Keep target/threadId/runId and the full input identical for retry; disconnection
does not cancel accepted work. Never copy an owner bearer token into an authored
page: its native interactions use publication-bound actions instead.
Use the official AG-UI client to receive text, public tool calls and their
results. The stream ends with the recorded run outcome. Repeating the same run
returns its events from the beginning. Use the message and tool-call IDs when
rebuilding the view. A routine can emit an `ag-ui` output with an `event` field
for state, activity and custom events.
