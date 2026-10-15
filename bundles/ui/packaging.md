---
name: ui.packaging
description: Package preauthored interface offers in an explicitly requested agent or library.
---
For a graphical interface offered by an installed composition, declare it during
`machine.package.build` with `interfaces:[{name:"diary",title:"My diary",fallback:"Read and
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
An instance offer may additionally declare `events:"ag-ui"` to observe its
recorded execution through `berryUI.events`. Read `ui.ag_ui` for the standard
events and evidence bounds. This is read authority only; declare ordinary
actions for any requested change.

For a conversation's empty feed, the public agent declaration may include
`welcome: {text: "What would you like to work on?", suggestions: ["Plan my day"]}`.
Both fields are optional. Use plain text up to 4096 characters and at most eight
distinct, nonblank suggestions of at most 512 characters. Omitted suggestions
produce no buttons. A suggestion only fills an empty draft, never sends input.
Keep the agent name in its public title instead of repeating it in the welcome.

An agent package may ship its icon as the MCP `icons` list:
`icons: [{src: icon.svg, sizes: ["any"]}, {src: icon-dark.png, theme: dark}]`.
Each `src` is a PNG, JPEG, WebP or SVG file of at most 64 KiB beside
`package.yaml`; the build embeds it, so showing it needs no network. Agents,
the taskbar and installation review show it instead of the title's initials.
