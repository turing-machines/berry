---
name: browser-work
description: "Operate this machine's visible browser through Playwright MCP: navigate, click, scroll, read pages and capture evidence."
tools:
  - browser
---
Load the computer instructions before starting a process:
[[../computer-work]]. This reading and its direct tools stay in the current frame.

Open the page the user will see with
browser {action:"open",url:"https://example.com",title:"Research"}.
Keep the receipt's id, driver WebSocket URL and automation line. The id selects
the session for browser {action:"close",session:"<id>"}; the driver URL connects
automation; automation is the exact spawn command for this machine's shell.
Neither is a CDP targetId or sessionId. The Browser panel shows the live page.
connected:true in browser {action:"list"} establishes the browser host connection.
The initial connected:false can precede host startup; it does not describe MCP
readiness. A driver waits at most 15 seconds for the host. Cloud starts the browser
on its worker; Desktop mounts its local page when the panel is open. Inspect the
session's error if connection fails. One session accepts one driver at a time.

The installation supplies a generic MCP client and the pinned Playwright MCP
server and BERRY_NODE, its executable. Start the persistent session once through
spawn with the receipt's automation line as given; no probe of the environment
precedes it. On macOS/Linux it reads:
```json
{"command":"\"$BERRY_NODE\" \"$BERRY_MCP_CLIENT\" \"$BERRY_NODE\" \"$BERRY_BROWSER_SERVER\" --cdp-endpoint '<driver URL from receipt>' --output-dir ."}
```
On native Windows (PowerShell):
```json
{"command":"& $env:BERRY_NODE $env:BERRY_MCP_CLIENT $env:BERRY_NODE $env:BERRY_BROWSER_SERVER --cdp-endpoint '<driver URL from receipt>' --output-dir ."}
```
No package installation, driver script or additional browser launch is needed.
The ready line lists available MCP tool names and each tool's required arguments
with their meaning; spell arguments as that running server names them, not as a
remembered version did: Playwright MCP takes the snapshot's element reference,
such as e12, as target. It proves protocol readiness;
call browser_snapshot and inspect the actual page before claiming it is usable:
the snapshot rides the reply when it fits, and artifactText carries the text of
the files a reply links, such as the snapshot the server writes after every
action, so no read of them is needed unless the reply names only the path.

For extraction, browser_evaluate accepts filename. Use it to write the returned
object or array directly as JSON, without the MCP prose wrapper:
```json
{"id":2,"tool":"browser_evaluate","args":{"function":"() => ({title: document.title, url: location.href})","filename":"page-data.json"}}
```
For a dataset, return the collected rows and name a fresh dataset file. Analyze
that JSON file directly with ordinary file tools and scripts. Do not parse JSON
out of the MCP transcript, copy its preview, or rewrite collected rows yourself.
For a small diagnostic such as scroll position or a count, omit filename and read
the inline result. Do not create and reread a file for every small observation.

Keep the returned process handle. Send one JSON line per request through stdin:
```json
{"process":"<process>","text":"{\"id\":1,\"tool\":\"browser_snapshot\",\"args\":{}}\n","waitMs":20000}
```
The client accepts these requests:
- {id} lists tool names, descriptions and required arguments. Follow nextCursor with {id,cursor}.
- {id,describe:"browser_click"} returns the exact foreign tool schema.
- {id,tool:"browser_click",args:{...}} invokes that tool on the same session.
Use the advertised schema; MCP arguments are not shell arguments or machine tools.
Foreign browser tools are called through this process, not as new native tools.

A reply carries the matching id, ok and result or error. Inspect ok and any
result.isError; process liveness or exitCode alone does not establish success.
If stdin returns before the reply, read the same process again without resending.
Requests run serially. A request's timeoutMs defaults to 50000 and may be set to
1..300000; stdin waitMs only controls how long Computer waits for output.
A timeout or unanswered dispatch is indeterminate: the action may have happened.
The client ends that session before queued commands execute. Start it again and
inspect the actual page before repeating a mutation. stop ends the client and
its MCP server; browser {action:"close",session:"<id>"} closes the Desktop page.
At task completion, disconnect automation with stop and leave the user's page
open for inspection unless they asked to close it.

Use the browser's ready operations:
- browser_snapshot reads the accessible page structure and element references.
  Read the saved snapshot when the reply is only a preview. Use fresh references
  from this page; navigation and DOM changes can invalidate them.
- browser_navigate, browser_click, browser_type and browser_press_key perform
  ordinary interaction. Read their returned page observations before acting again.
  A click that times out because another element intercepts pointer events
  (a styled toggle's label over its checkbox) succeeds on the intercepting
  element, or through browser_evaluate on the control itself.
- browser_take_screenshot captures evidence. Describe its schema before supplying
  optional fields. Desktop captures the current viewport in PNG or JPEG; scroll
  to inspect another region instead of requesting fullPage.
- browser_evaluate or browser_run_code_unsafe handle extraction and operations such as
  scrolling when the ordinary tools do not suffice. Describe the tool first;
  these are MCP calls, not a separate JavaScript command protocol.

Every call reply names path and bytes for its complete JSON result, including
small replies, and artifacts, the absolute paths of the files the result links,
such as a snapshot or an evaluation result written with filename, with their text
in artifactText when it fits the reply; read a file by path only when it does not. Analyze that file directly: content entries retain their exact
text; image/audio entries name separate files with path, mimeType and bytes.
The reply's cwd is the MCP process working directory. With output-dir set to
that directory, relative artifact links in a tool result resolve there, not
inside the client's .mcp result directory. Read the named artifact with read_file;
do not repeat an operation merely to rediscover a file it already saved.
Use read_file on an image path to inspect it; publish final files as described by
computer-work. Large
replies include only a preview; read the saved result before using page references
or treating it as complete. MCP may itself return artifact paths in text.
Keep source text unchanged; derived scores and normalized fields belong beside
it. Persist and check the extracted row count before analysis.

Inspect actual elements before selecting entries. A zero selector count is not
evidence of absent content, virtualization or shadow DOM. After a scroll that
does not advance, inspect a fresh screenshot or snapshot with boxes:true before
retrying. Match a visible element, not the first hidden copy. Measure the actual
scrolling element (document.scrollingElement or a visible scroll container), its
position and viewport; bring the last visible entry or continuation into view.
Wait for a changed count or visible loading completion with a finite timeout.
Collect bounded batches and save each one. Reset the no-growth counter when a
batch adds entries; compare against the previous batch, not the initial count.
Deduplicate by stable item ID or permalink; if absent, use the full author and
text together and disclose that approximation. Never truncate identity keys.
Empty text and duplicate identity are different exclusions. Return collected,
empty and duplicate counts plus the stopping reason; inspect a small sample
instead of printing the entire dataset. A stable count or chosen scroll limit
does not prove the page is exhausted. Preserve the selected sort and report coverage.

Select recent material by observed publication time, not rank or view count.
For analysis, use the computer-work verification rules. State the scoring method
and its limits; a fitted curve proves neither normality nor representativeness.
Only cite tests actually run and read. Distinguish text tone from attitude toward
the subject, and do not generalize a convenience sample to an audience.

When the user requests collection through the browser, use the displayed page
and its pagination. Direct HTTP downloads or another scraper do not establish
what was observed here. Do not invent selectors, tokens or page contents.

The MCP server attaches to one existing page and its descendants with
noDefaults:true. Do not request a separate browser, isolated context or new tab.
The machine's browser host owns page lifetime: use browser to open/close sessions, not MCP's
browser_close or tab-creation commands. Recent real user input temporarily owns
control; let the user finish and inspect the page before retrying.
