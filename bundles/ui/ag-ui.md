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

For an existing agent instance, a packaged offer can declare `scope:"instance"`
and `events:"ag-ui"`. In its HTML page use
`berryUI.events({executionId?,after?})` for `{events,cursor,more}`. Keep a cursor
per execution and follow only recorded child/continuation references. Opening
and reading never run or resume work. Standard ActivitySnapshot events describe
native positions and current execution status; Tool Call events carry public
calls/results. Application STATE_SNAPSHOT/STATE_DELTA retain their own meaning.
Inspect `metadata.berry` for native provenance and complete versus preview
evidence; a truncated preview is not the original value. This read authority is
limited to the attached instance and must be declared explicitly. Mutations
still use the offer's finite, separately declared actions.
