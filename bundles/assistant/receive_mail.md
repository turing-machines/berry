---
name: receive_mail
description: Poll a configured mailbox through the shared mail library. Schedule this export with a granted finite recipient to admit original incoming correspondence without polling inference.
language: javascript
tools: [poll_mail]
---
export default function (input, tools) { return tools.poll_mail(input) }
