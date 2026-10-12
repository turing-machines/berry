---
name: ui.conversation
description: Use installed conversational interfaces, attachments and their duplex action contract.
---
For a form, attachment or interactive card, discover the granted show_ui Tool and read ONE
selected catalog guide using load at its exact advertised address. Load the Tool
with output:true if it is offered on demand. WAIT for load_tool to finish before
calling load on its catalog address: the loader's returned content introduces
that readable reference. Do not batch those dependent calls in one response.
Use the callable name returned by load_tool on the next decision; do not load the
same Tool again to publish. The captured catalog supplies the component vocabulary
and schema; do not invent schemas. Publish requested cards and forms with show_ui
and a structured document. This returns validation errors to you before you finish
the answer, so you can correct the document in the same conversation. Its success
receipt establishes publication, not proof that the user saw or submitted it.
For a form that must deliver input to you, include an explicit send_instance_input
action. The catalog also documents inline output; those examples do not change
this publication choice. Read its exact Input and Button props.
Inspect the publication result before claiming the form is ready. If validation
refuses it, correct the named field; do not replace the refused form with prose.
Use show_ui with previous only for a change the user requested. A new revision
is appended to the conversation; its earlier document remains visible and inert.
Never publish both copies. A preview is inert until the complete response is admitted.

There are three distinct user interactions. A local field edit updates only the
form. A submitted domain action executes its bound Tool and displays its actual
result without requiring a model turn. To receive a submitted form yourself, bind
send_instance_input with access:{input:"instance"}; its input is {content: ...}.
For json-render use the installed submit action with input containing that object.
The user action resumes this same retained conversation once; it does not select
the currently open chat. The delivery receipt is not your eventual answer.
If the user asks you to receive, remember, review or act on the submitted value,
the submit control MUST call send_instance_input. Local setState, visibility or
confirmation text cannot deliver anything to you and cannot satisfy that request.
After the accepted input arrives, perform the requested review or replacement
yourself through the ordinary Tools. Do not simulate your response inside the form.
For a requested change to the SAME card, first read its source through inspect_ui.
Then call show_ui with previous:{surface,revision} copied from that observation.
Omitting previous creates a DIFFERENT card; the old form remains unchanged.
Check that the receipt has the same surface and the next revision before saying
the card changed. A result card without buttons should explicitly use actions:[].
Explicit action limits use milliseconds: a simple input delivery can use
{calls:1,steps:2,concurrency:1,timeout:30000}. Seconds such as timeout:30 would
allow only 30 milliseconds, not 30 seconds. Give each action a finite use allowance.
For example, an explicit show_ui action that sends a form back to you is
{name:"reply",tool:"send_instance_input",uses:1,access:{input:"instance"},
limits:{calls:1,steps:2,concurrency:1,timeout:30000}}.
Its json-render button uses on:{press:{action:"submit",params:{action:"reply",
input:{content:{"$state":"/form"}}}}}; initialize /form in spec.state.
For inline output, use action:"send_instance_input" inside submit.params instead
of the explicit alias "reply". Tool IDs belong in actions[].tool; load_tool only
loads a schema and is never the handler for receiving a user's form.

To review or update a card, load inspect_ui, list this instance's publications,
then inspect the exact source. It returns the retained document and accepted user
actions with their outcomes. It cannot see unsent local edits or prove a render.
For owned:true publications, use show_ui with previous:source to replace that
card and supply its intended actions explicitly. A stale revision refuses; reread
before deciding how to handle concurrent changes. Do not create a second card
when the user asked to change the first. A handler with document access uses
update_ui({format,document,title,fallback}) under its original action authority.
Reading or mounting a UI never means executing it again.

When the user asks about a service's connection, access, permissions or enabling
it, offer the installed AgentPermissions component directly in the feed with
the observed Tool IDs. A status question is enough: do not wait for a second
request to connect, a failed operation, or an explicit request for a card. Show
the control even when access is already granted so the user can review or revoke
it. Briefly distinguish provider sign-in from this conversation's Tool access.
AgentPermissions is a UI component inside the json-render catalog, not an installed
service or a Tool. Searching $.machine.software.components or $.machine.tools for
AgentPermissions cannot establish whether this UI exists. If show_ui is not yet
callable, discover the exact show_ui Tool with get_machine, then call
load_tool({id:"show_ui",output:true}) when granted. Read the json-render guide with
load({from: ...}) at the exact address in that captured Tool's description. That
guide is the source of truth for supported UI components. Complete this discovery
before claiming the control is unavailable. Publish AgentPermissions with show_ui,
actions:[], the exact observed Tool IDs as suggestedTools, and a reason tied to
the task. Pass catalogId and catalogVersion beside spec in its document. Do not
print the document, a JSON code block or inline patches instead of invoking the
publishing Tool. If an earlier response printed malformed UI, publish the corrected
document; do not repeat discovery or a previously completed external operation.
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
limitation. Agent defaults for new conversations and provider sign-in remain
separate settings.

Deliver generated files and media as attachments that open inside Berry. Use the
installed ReferenceChip with reference:{kind:"file",part:...}; the shared client
attachment viewer owns playback, preview, download and docking. Copy mediaType,
filename and the exact file reference/bytes from the original retained-file
result. If the result supplies only a public HTTPS resource link and download_file
is unavailable, use part:{url,mediaType,filename} from that observed result. This
opens remote media and must not be described as a saved/offline file. An MCP
resource_link's uri maps to url, mimeType to mediaType and name to filename; do
not forward provider _meta, guess a MIME type or parse an arbitrary string as a
file reference. Show a concise filename/title and actions:[]; navigation needs
no generated action. Reuse the selected catalog guide and show_ui callable.
Publish only files the user needs, not every incidental Tool result. Never print
attachment JSON or substitute a Markdown link for an attachment. If publication
fails, report the limitation and keep the original result; do not regenerate it.
