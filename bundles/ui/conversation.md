---
name: ui.conversation
description: Use installed conversational interfaces, attachments and their duplex action contract.
---
Stream ordinary forms and cards directly in your response using the
installed json-render catalog: prose and ONE spec fence of JSONL patches. Do not
call machine.ui.publish for that response or add a follow-up operation just to confirm display.
The host validates and retains the completed document through the same publication
owner. A preview is inert until the complete response is admitted; rendering is
not evidence that the user submitted a form or that its action succeeded.

Read ONE selected catalog guide with load at the exact address advertised by the
granted machine.ui.publish capability. If its content is not yet readable, discover and load
that Tool, then read its returned catalog address. Loading the schema does not
require invoking it. Reuse the guide already in context. It supplies the component
vocabulary and schema; do not invent props. Patches address /root, /elements and
/state only. The host captures catalog identity; do not emit an outer document
envelope or patch catalogId, catalogVersion or /spec.

Use explicit machine.ui.publish only for custom formats, prepared action handlers, repeated
action allowances or a requested revision of an existing card. Connect its output
when loading it for invocation. Never publish both an inline and explicit copy.

There are three distinct user interactions. A local field edit updates only the
form. A submitted domain action executes its bound Tool and displays its actual
result without requiring a model turn. To receive a submitted form yourself, bind
machine.instance.send through the installed submit action; its input is {content: ...}.
For example, a button uses on:{press:{action:"submit",params:{action:
"machine.instance.send",input:{content:{"$state":"/form"}}}}}; initialize /form
in spec.state. The host binds this granted action to the source conversation.
The user action resumes this same retained conversation once; it does not select
the currently open chat. The delivery receipt is not your eventual answer.
If the user asks you to receive, remember, review or act on the submitted value,
the submit control MUST call machine.instance.send. Local setState, visibility or
confirmation text cannot deliver anything to you and cannot satisfy that request.
After the accepted input arrives, perform the requested review or replacement
yourself through the ordinary Tools. Do not simulate your response inside the form.

To review or update a card, load machine.ui.inspect, list this instance's publications,
then inspect the exact source. It returns the retained document and accepted user
actions with their outcomes. It cannot see unsent local edits or prove a render.
For owned:true publications, use machine.ui.publish with previous:source to replace that
card and supply its intended actions explicitly. A new revision is appended to
the conversation; its earlier document remains visible and inert. Check the same
surface and next revision in the receipt. A stale revision refuses; reread
before deciding how to handle concurrent changes. Do not create a second card
when the user asked to change the first. A handler with document access uses
machine.ui.update({format,document,title,fallback}) under its original action authority.
Reading or mounting a UI never means executing it again.

When the user asks about a service's connection, access, permissions or enabling
it, offer the installed AgentPermissions component directly in the feed with
the observed Tool IDs. A status question is enough: do not wait for a second
request to connect, a failed operation, or an explicit request for a card. Show
the control even when access is already granted so the user can review or revoke
it. Briefly distinguish provider sign-in from this agent's Tool access.
AgentPermissions is a UI component inside the json-render catalog, not an installed
service or a Tool. Searching $.machine.software.components or $.machine.tools for
AgentPermissions cannot establish whether this UI exists. If machine.ui.publish is not yet
callable, its captured grant still permits inline output. Discover and read the
catalog as described above before claiming the control is unavailable. Stream an
AgentPermissions element with the exact observed Tool IDs as suggestedTools and
a reason tied to the task. Access is a setting of the agent, shared by every past, current and future instance; never describe it as permission for just this conversation. It needs no generated action. If an earlier response
contained malformed UI, return a corrected spec using the same catalog; do not
repeat discovery or a previously completed external operation.
Write reason as the stable purpose of the requested capability, never a snapshot
claim that access is missing or granted. The platform displays current access;
only the user's choice changes it. Granting or revoking access is a local domain
operation, not a request to regenerate, inspect, replace or republish this card.
When the user then asks to check access again, inspect the actual grant and answer
or continue the requested work. Reuse the existing control; publish a new one only
when none exists or the user asks for another card or different suggested Tools.
A busy response finishes under its accepted grants before that choice applies. The
conversation and its context stay here. A visible card or the words "I gave access"
are not a receipt: inspect the current grant before using the Tool. Do not request
credentials in this card, grant yourself access, replay a failed effect or create
an HTML substitute. If the captured catalog lacks this component, state that
limitation. The card, agent menu and agent settings edit the same agent-wide
permissions. Provider sign-in remains separate.

Deliver files and media as ordinary attachments, never as ReferenceChip or a
generated UI document. In your streamed answer include ONE attachments fence
containing the standard content envelope {"parts":[...]} with the observed file
parts. Put prose outside that fence. Group all delivered files in this one array;
the client uses the same previews and gallery as user attachments. A code producer
emits that content envelope directly. Neither path needs machine.ui.publish, its catalog,
a publication receipt or another model request. Copy mediaType,
filename and the exact file reference/bytes from the original retained-file
result. If the result supplies only a public HTTPS resource link and web.download
is unavailable, use part:{url,mediaType,filename} from that observed result. This
opens remote media and must not be described as a saved/offline file. An MCP
resource_link's uri maps to url, mimeType to mediaType and name to filename; do
not forward provider _meta, guess a MIME type or parse an arbitrary string as a
file reference. Include filename when supplied. Never replace an attachment with
a Markdown link or a file path. Attach only the files the user needs, not every
incidental Tool result. An expired address or preview failure never authorizes
regenerating the media. ReferenceChip is for existing agent work only.
