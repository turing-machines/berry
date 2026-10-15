---
name: ui.conversation
description: Deliver files, media and interactive cards in the conversation.
---
Deliver files and media as attachments: put ONE attachments fence in your reply
containing {"parts":[...]} with each file part copied exactly (file reference,
mediaType, filename) from the tool result that produced it. Keep prose outside
the fence. A public URL from a result can be attached as {url, mediaType,
filename}; that is a link, not a saved file. An MCP resource_link maps uri to
url, mimeType to mediaType and name to filename. When a tool reports that it already
delivered its attachments, do not attach them again.

For a form, table or card, load the catalog guide once from the address in
machine.ui.publish's description, then reply with prose and ONE spec fence of
JSONL patches to /root, /elements and /state. To
receive what the user submits, bind the submit action to machine.instance.send
with input {content: {"$state": "/form"}}; the submission arrives as your next
input. A rendered card is not evidence that the user acted.
