---
name: ui.guide
description: Choose ready-made input controls, declarative components or custom interfaces using the machine UI subsystem.
---
Generated UI is content used by the existing agent. Conversation, a page and an
embedded region are placements. Publishing UI does not create an agent.

For a question with answer choices, use machine.user.request:
{question:"Which format?",options:[{id:"short",label:"Short"},{id:"detailed",label:"Detailed"}],multiple:false,allowText:true}
The Tool displays controls through its explicitly forwarded output port. Finish
this turn without calling machine.ui.publish. The user chooses in
host-owned controls. Their inputResponse contains the exact source, question,
selected IDs/labels and optional text; declined means no answer was supplied.
For multiple selections set multiple:true. Empty options with allowText:true
requests free text. A question accepts one submission. Ask a new question when
another answer is required. Reading this guide grants no Tools or input port.

For forms, tables, tabs, cards and compositions of controls, read the installed
catalog guide from the exact load address in machine.ui.publish's Tool description.
ONE selected guide contains the document grammar and all component schemas.
Publish the structured document with machine.ui.publish and inspect its validation result
before finishing the answer. Correct refused fields using the catalog; never
assume a catalog or version or print the document instead of publishing it.
The general component guide is [[ui.catalogs]]. For the A2UI wire profile, use [[ui.a2ui]].

A component action and an answer to a pending question have different meanings.
A declarative form action invokes its explicitly bound handler; it does not
implicitly answer a question or send a message to the currently selected chat.

For a custom visualization or interface requiring authored HTML/JS:

[[ui.html]]

Use this when the requested interaction needs custom rendering or behavior.
Ordinary clarification, answer choices and quick replies use the input controls
above. Never write files, build an agent or start a service to ask a question.

Additional capabilities, loaded only when needed:
- Existing-agent packaging and launcher offers: [[ui.packaging]]
- Explicit instance input, document revisions and drafts: [[ui.actions]]
- MCP App integration: [[ui.mcp_app]]
- External frontend using AG-UI: [[ui.ag_ui]]

Use available capabilities only. If this composition cannot request input, ask
in ordinary text; do not manufacture a web application to work around the grant.
