---
name: ui.actions
description: Delegate instance input and document revision; retain drafts and recover UI actions across clients.
---
For recoverable surface actions include `<script src="api/client.js"></script>`.
It supplies `berryUI.pending()`, `submit(action,input,requestId)`, `retry(requestId)`,
`inspect(requestId)` and `acknowledge(requestId)`. Allocate a UUID for each new
intent. The enclosing Berry client retains the exact source/action/input/ID before
sending; a lost response remains pending after browser restart or remount in the
same client profile and origin. Offer recovery of pending requests on reopening;
never generate replacement IDs or automatically submit on replay. `submit`/`retry`
return `{interactionId,executionId}` or `{refused}`; `inspect` returns the recorded
outcome (null while running), or the retained refusal. Show the actual result,
then acknowledge it. Only terminal results or known refusals can be acknowledged;
HTTP/bridge failures are not refusals. Accepted work survives closing the UI.

The bridge is restricted to this publication's declared actions and saved
requests. It has no machine credentials, arbitrary target selection or approval
authority. Berry also displays pending actions outside the HTML, including for a
historical revision that cannot be mounted. Direct `api/calls/name` and
`api/executions/interactionId` HTTP remain available, but bypass the client outbox:
the caller then owns retention and recovery of IDs. This SDK applies to published
surfaces; ordinary `machine.service.serve` sites keep their own contract. Offline unsent requests and local DOM state stay client-owned. Explicit machine
drafts and accepted action discovery are available separately, as described below.
Use machine state or managed backend files for application records.

For data shared by one conversation and its attached graphical handlers, use
`machine.instance.state.read({key})` and `machine.instance.state.write({key,version,value})`. Declare
these Tools in handlers and requirements and set `access:{state:"instance"}` on
the relevant UI actions. The machine selects the namespace from accepted call
provenance. No instance ID or namespace is accepted in arguments. The same key
in another instance is different state. Shared machine.state.read/machine.state.write remain useful
when sharing is intended; prefix naming is not privacy. Host file/process grants
remain separate. `machine.instance.read({})` is still available for stable
`{instanceId}` and, under attached actions, `source` provenance.

To send a graphical action to this instance's input, declare
`access:{input:"instance"}` and a finite handler using
`machine.instance.send({content: ...})`. The associated agent must have an input
port. The Tool continues that retained instance when supported, deduplicates
its message across successors and returns `{executionId,sequence}`. This is an
input-delivery receipt, not the agent's reply or completion. No page-provided
recipient and no ambient selected chat are used.

To replace the document from an action, declare
`access:{publication:"document"}` and grant `machine.ui.update`. Call it with
`{format,document,title,fallback}` using the installed renderer's document schema;
its source is selected from the admitted action.
An optional `source` must match that exact revision, including on retries.
`format` is required and selects a host-installed renderer.
Stale source revisions fail.
Recipients, permissions, attachment and already-spent action uses survive the
replacement; this is not publication ownership or permission to renew authority.
Combine these access fields only when the handler actually needs each capability.
The owner resource has explicit `renew_actions` for a new finite allowance;
the HTML bridge cannot call it. Closing UI does not cancel work.

The agent can load machine.ui.inspect to discover publications attached to its original
instance and read their retained documents, accepted actions and actual outcomes.
It is a read operation, not an action retry or a rendering acknowledgement.
The agent replaces its own publication using machine.ui.publish({previous:source,...});
an attached handler uses machine.ui.update under the access described above. These are
different scopes over the same Surfaces owner, with the same revision checks.

The SDK also provides `readDraft(name)` and `writeDraft(name,version,value)` for
small durable form drafts of this exact surface revision (32 keys, 64 KiB each).
Read the version, then save; a conflict requires rereading and a decision, not
blind overwrite. Retired/replaced drafts remain readable and become read-only.
Use `interactions(after?)` to discover accepted actions from another authorized
client and `inspectInteraction(interactionId)` to observe their results. These
are distinct from `pending()`, which contains this client's local delivery
outbox. Loading a draft or listing interactions does not submit work. Drafts
are ordinary retained JSON, never credentials, privileged approvals or a domain
database. Only data that reached the machine is available on another device.
