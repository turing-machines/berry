---
name: ui.html
description: Publish a custom isolated HTML interface when ready-made controls or declarative components do not express the task.
---
Use this profile only when installed declarative components cannot express the
requested custom rendering. Ordinary choices use machine.user.request; forms,
tables and tabs use the catalog. Call machine.ui.publish once:
machine.ui.publish({format:"html",title:"Example",fallback:"Interactive example",
  document:"<html>...</html>",actions:[]})
The host validates and retains the document, emits it through the explicitly
connected output port, and returns its exact source. No resource files or
preliminary publication. Keep intrinsic content height, not viewport-sized CSS.
Local UI editing, filtering and calculations can run in the isolated document.
For an authored application with multiple files, use ordinary application
packaging and its interface offers, described in ui.packaging.
To replace an owned document, pass its exact source in previous; machine.ui.unpublish
refuses new actions without cancelling accepted work or deleting data.

When the component needs machine capabilities, explicitly bind only the Tools
it needs in machine.ui.publish.actions. For example:
{name:"load",tool:"machine.instance.state.read",access:{state:"instance"},uses:128,
 limits:{calls:1,steps:3,concurrency:1,timeout:30000}}
{name:"save",tool:"machine.instance.state.write",access:{state:"instance"},uses:128,
 limits:{calls:1,steps:3,concurrency:1,timeout:30000}}
These actions invoke already available machine capabilities, not new agents.
Their input is exactly the Tool input. load takes {key}; save takes
{key,version,value}, using the version returned by the preceding load/save.
Choose an application-specific key. Instance State is durable across reopening;
localStorage and UI drafts are not a substitute for saved application records.

Load <script src="api/client.js"></script> for the berryUI bridge. Submit with
berryUI.submit(action,input,requestId); this returns a delivery receipt. Poll
berryUI.inspect(requestId) until outcome or refusal, and check outcome.status
before displaying success: success is exactly outcome.status === "completed";
other terminal statuses are failures, not "ok" or "success" aliases. The Tool
result is outcome.content. A minimal result loop is:
const receipt = await berryUI.submit(action, input, requestId);
if (receipt.refused) throw Error(receipt.refused);
const deadline = Date.now() + 60000;
while (Date.now() < deadline) {
  const result = await berryUI.inspect(requestId);
  if (result.refused) throw Error(result.refused);
  if (result.outcome) {
    await berryUI.acknowledge(requestId);
    if (result.outcome.status !== "completed") throw Error(JSON.stringify(result.outcome.content));
    return result.outcome.content;
  }
  await new Promise(resolve => setTimeout(resolve, 100));
}
throw Error("Action still pending; retain its request ID and offer recovery");
Acknowledge an observed terminal result with berryUI.acknowledge(requestId). On uncertain
transport, inspect/retry that same request ID; never issue a fresh save blindly.
Disable conflicting edits until initial load completes. On load failure keep
Save disabled and offer retry. On uncertain submission keep its original input
and ID, expose recovery from berryUI.pending(), and never create a replacement
mutation merely because the page or connection restarted.
The bridge exposes only the explicitly bound actions, not arbitrary Tool calls.
