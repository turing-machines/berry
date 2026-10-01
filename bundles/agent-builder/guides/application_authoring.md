---
name: application_authoring
description: Application interfaces, process IO, persistent data and observable product verification.
---
Use gen_ui to load installed interface guidance when needed. Conversation and
graphical UI are independent optional interfaces. Ordinary rendering requires
no inference. The common WorkArea owns title and window actions; do not repeat
them in the page. Declare an interface offer; scope:instance explicitly binds
instance authority. A source export alone does not attach an interface.

Ordinary HTTP servers run as process services. Use start_service for continuing
processes, exec for finite commands. Continuing services use restore:true and
their own recipient:{root,entry,limits}. A separate connect_service is scoped to
its execution, not durable ownership. Copy the exact prepared root.
Package every authored server/UI file as a resource and serve the tested
revision. Use revision-specific code paths and separate mutable data paths.

JSONL stdout frames contain exactly id and content. id is a nonempty string;
content is the actual JSON input, not a string containing JSON. Serialize the
whole frame once and append a newline. One connection selects one recipient.
Route an action field inside content when several operations are needed;
top-level method/entry fields cannot select another export.
stdin first reports accepted:{executionId}, then output or a terminal
{id,executionId,outcome}. Register HTTP waiters before sending stdout. Keep the
response open until outcome or expose receipt/outcome polling. Never invent
execution IDs or embed the owner bearer token in a process or browser.
Finite recipients create fresh invocations; execution recipients address a
retained input port. Code uses context.receive() and context.emit(value).
Resident waiting needs no inference.

Object fields named base64 are not automatically model media. Preserve real
uploaded bytes and MIME types, sending native media parts to capable models.
Keep large media in durable files and bounded records, not an ever-growing
base64 array in one State value. localStorage alone does not establish
machine-owned persistence across clients.

Show progress and errors in empty, loading and populated states. Use accessible
labels and revalidate assets or use immutable URLs during iteration.
Verify edits with before/after data, undo with restored values, and exports
with actual downloaded bytes. Successful clicks and HTTP status are insufficient.
Use browser_handle_dialog and browser_file_upload for agent-owned interactions;
automated checks must not require the user to dismiss dialogs. Inspect actual
pixels after the final revision for visual requirements. A capture limitation
does not authorize taking user focus or pretending that the screenshot exists.

## Embedded presentation is part of the application contract

Berry displays a process's HTTP UI in an isolated iframe on another local origin.
A server header Content-Security-Policy: frame-ancestors 'self' or X-Frame-Options:
SAMEORIGIN/DENY blocks that UI even when standalone navigation and HTTP requests
work. For a local application use an explicit frame-ancestors allowlist covering
its Berry client, such as http://127.0.0.1:* http://localhost:*. Keep the other CSP
restrictions appropriate to the application's own assets; do not remove security
headers wholesale or grant the embedded page owner credentials. Scope this to
local presentation; remote deployment requires its actual client origins.
Check the response headers and test a real cross-origin embedded page before
claiming that the UI works in Berry. Standalone browser_navigate is insufficient
for frame policy. Observe console/network errors and pixels, not only DOM text.
An application can show useful empty/loading/error states before inference returns.

The app must be operable at the current stage of development. Leave its exact
candidate service running for independent verification. Stop obsolete services
only; do not clean away test evidence or the only running candidate. Report its
exact service ID and URL. Starting a routine does not start its process or attach
an HTTP interface. A JSON manifest packaged as a resource is inert data unless
some declared executable path actually consumes it.

## Complete process bridge example

The server uses ordinary Node IO. Reserve stdout for frames, stderr for diagnostics.
Register the pending request before writing; one id identifies one request. The
accepted frame is not an HTTP success payload. Handle rejection, failure and
unknown terminal outcomes. The application owns durable request records and
recovery; restarting a process does not replay lost in-memory Promises safely.

```javascript
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
const pending = new Map();
const lines = createInterface({input: process.stdin});
lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); }
  catch { console.error('Invalid machine reply'); return; }
  const request = pending.get(message.id);
  if (!request) return;
  if (message.accepted) {
    request.executionId = message.accepted.executionId;
    return;
  }
  if (!message.error && !message.outcome) return;
  pending.delete(message.id);
  if (message.error) request.reject(new Error(message.error.message));
  else if (message.outcome.status !== 'completed') {
    request.reject(new Error(JSON.stringify(message.outcome)));
  } else request.resolve(message.outcome.content);
});
export function invoke(content) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject});
    process.stdout.write(JSON.stringify({id, content}) + '\n', error => {
      if (error) { pending.delete(id); reject(error); }
    });
  });
}
```

This finite snippet explains correlation; a production server must also resolve
outstanding waiters on stdin closure and implement the requested persistence and
cancellation policy. Do not resend an uncertain request under a new identity.

## Packaged interfaces and HTTP sites

build_agent.interfaces follows its actual input schema. The index names a retained
resource URI. The associated entry and action entries must be public callable
exports. scope: instance requires entry and attaches to that exact instance;
otherwise the offer is standalone. Export association alone is not attachment.
Actions name finite handlers with explicit uses and limits. Instance state/input
or publication updates require the corresponding access declaration and granted
Tools. Conversation plus a declared interface uses the common auxiliary dock;
a UI-only application uses the main region. No second title/header is needed.
Use gen_ui for the installed renderer's bridge contract before writing an offer.
The server-backed app is a different surface from a packaged interface: opening
one does not automatically associate it with a conversation entry.

serve uses packaged resources and exposes declared exports through its scoped
HTTP API. start_service runs a real executable and can connect stdout/stdin to a
finite prepared export. Use the path requested by the user; do not replace a
required process chain with a mock, direct provider call or static fake response.
A prepared root binds authority and models; a service ID identifies lifecycle;
an executionId identifies one request. Keep these values separate and exact.
