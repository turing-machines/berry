---
name: ui.catalogs
description: Compose installed component catalogs without writing frontend code or creating another agent.
---
For a form in a Berry session use the `ui.a2ui` guide for the supported catalog
and a complete `ui_publish` example. Pick the controls, data paths and action
names from that catalog. Bind submitted actions to entries the publisher can
call. Use the `ui.html` guide when the interaction needs custom rendering.

Some conversation clients supply a json-render catalog for inline cards. With
that renderer, use the supplied schema and emit one spec fence with JSONL patches
to /root, /elements and /state. Initialize state before referring to it. The
client owns presentation and any submit bridge it explicitly supplies. A preview
or a local edit provides no evidence that a runtime action was accepted.
