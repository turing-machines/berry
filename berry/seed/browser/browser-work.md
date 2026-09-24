---
model:
  class: generation
name: browser-work
description: "Operate this machine's visible browser through Playwright MCP: navigate, click, scroll, read pages and capture evidence."
tools:
  - browser
  - mcp
  - read_file
---
Load the computer instructions before starting a process:
[[../computer-work]]. This reading and its direct tools stay in the current frame.

Open the page the user will see with
browser {action:"open",url:"https://example.com",title:"Research"}.
Opening a page connects its automation: the receipt's automation names the
connection and the browser tools now offered by name, such as browser_snapshot,
browser_navigate, browser_click, browser_type and browser_evaluate. Call them
directly, as any tool; nothing is started by hand. The receipt's consoleErrors
lists the errors the page's console reported since it loaded. The receipt's id
selects the session for browser {action:"close",session:"<id>"}, which ends the
automation with the page; the driver URL is the page's, not a CDP targetId or
sessionId. Opening a page that is already open loads it afresh in its session,
with its automation, and the receipt says reloaded: after changing a page's
files, open it again. A workspace path is resolved to the file's content when it
is opened, so location.reload() shows the version the page loaded.
The Browser panel shows the live page. connected:true in browser {action:"list"}
establishes the browser host connection; the initial connected:false can precede
host startup. Cloud starts the browser on its worker; Desktop mounts its local
page when the panel is open. Inspect the session's error if connection fails, and
automation.error if the page stands without its tools. One session accepts one
driver at a time.

Each call's receipt carries ok and the foreign result: inspect result.isError.
The receipt of a call that shows the page names it under page: url, title and
change, whether the URL is new or the same and which lines the page gained or
lost since the last reply that showed it, so the reply of a click or a
navigation is the reading of its outcome and a snapshot after it reads the
same page again; browser_type and browser_fill_form get the same page field
from a reading the client makes for them. page.readings counts the calls that
have read the page since it last showed a change: a page read again without an
action between reads the same. A long table or list rides in the snapshot by
its first rows and one line with the count of the rest: the rows past it are
read with browser_evaluate, or the table is narrowed with the page's own
filter. The first reply from a site carries links, its navigation's links with
each menu's path: the next page is named by its address from that list, not
guessed and not reached by clicking through the menu. browser_read_pages reads
many pages with one function in one call and comes back: use it whenever the
same reading is wanted from several pages, never one navigation and one
evaluation per page. A single filter field of a grid takes browser_type with
submit:true, which applies it; a panel of several fields is opened, filled with
browser_fill_form and applied. Two calls on the same browser in one generation
are answered in turn: make them together when neither needs the other's reply.
A reply "Invalid arguments … expected string, received undefined" to a call you
wrote whole means its arguments were lost on the way to the record: repeat the
same call once, unchanged, before changing approach.
indeterminate means the action may have happened and the connection ended; open
the page again and inspect it before repeating a mutation. A change is done when
the page shows it saved: a request composed by hand and sent is not a save until
the page confirms it. A reply names path and
bytes for its complete JSON result, artifacts, the absolute paths of the files the
result links, and their text in artifactText when it fits, else its head with
the byte count; read a file by path only for what the head leaves out. Use fresh element references, such as e12, from
browser_snapshot: navigation and DOM changes invalidate them.
For extraction, browser_evaluate with filename saves its returned object or
array as plain JSON. For example:
```json
{"function":"() => ({title: document.title, url: location.href})","filename":"page-data.json"}
```
Analyze that saved file directly. Preserve collected source text; derived fields
belong beside it. For small diagnostics, omit filename and use the inline result.

Any other MCP server connects the same way: mcp {action:"connect",command:"<the
server's shell line>",name:"<name>"} starts it, records its catalog and offers its
tools by name until mcp {action:"disconnect",connection:"<id>"}. Leave the user's
page open for inspection unless asked to close it.

Use the browser's ready operations:
- browser_snapshot reads the accessible page structure and element references.
  A click or navigation reply already links the new page's snapshot and carries
  its text: read that before asking for another. A refusal of a stale reference
  carries pageNow, the page's snapshot now: take the live reference from it. An act whose reply says it was
  performed shows the page after it: the act is done, never repeat it. On a large page, snapshot the
  element you need with target, or query the DOM with browser_evaluate. Use
  fresh references from this page; navigation and DOM changes can invalidate them.
- browser_navigate, browser_click, browser_type and browser_press_key perform
  ordinary interaction. Read their returned page observations before acting again.
  browser_navigate and browser_read_pages take this machine's own addresses as
  browser open does: /workspace/<path> and file:///workspace/<path>.
  A click that times out because another element intercepts pointer events
  (a styled toggle's label over its checkbox) succeeds on the intercepting
  element, or through browser_evaluate on the control itself.
- browser_take_screenshot captures evidence, and its reply shows the picture
  itself (`media`): look at it there, never read its file. Describe its schema
  before supplying optional fields. Desktop captures the current viewport in PNG
  or JPEG; scroll to inspect another region instead of requesting fullPage.
- browser_evaluate or browser_run_code_unsafe handle extraction and operations such as
  scrolling when the ordinary tools do not suffice. Describe the tool first;
  these are MCP calls, not a separate JavaScript command protocol.

Every call reply names path and bytes for its complete JSON result, including
small replies, and artifacts, the absolute paths of the files the result links,
such as a snapshot or an evaluation result written with filename, with their text
in artifactText when it fits the reply; read a file by path only when it does not. Analyze that file directly: content entries retain their exact
text; image/audio entries name separate files with path, mimeType and bytes.
The reply's cwd is the MCP process working directory, and relative artifact
links in a tool result resolve from it: a file the browser wrote unasked, a page
snapshot, a console log, a download, stands under .mcp/browser there, and a file
you named with filename stands where you named it. Read the named artifact with read_file;
do not repeat an operation merely to rediscover a file it already saved.
A picture a reply carries is shown with the reply; publish final files as
described by computer-work. Large
replies include only a preview; read the saved result before using page references
or treating it as complete. MCP may itself return artifact paths in text.
Keep source text unchanged; derived scores and normalized fields belong beside
it. Persist and check the extracted row count before analysis.

What the DOM holds is read before more is loaded: extract the entries already
present (their text, not the tree), save them, then scroll for the rest. A
consent wall, sign-in prompt or "not a bot" dialog is one overlay element over a
page already loaded beneath it: hide or remove that element and its backdrop
only. Never hide, remove or restyle its ancestors, html or body: the page
beneath collapses to zero height and reads as empty. YouTube scrolls the
document itself: document.body has no height there, and comments load as
document.scrollingElement scrolls. Looking is a call: the intention to take a
screenshot or a snapshot is browser_take_screenshot or browser_snapshot in the
same response, never words alone, which end the turn with the task waiting.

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
and its pagination. The page's own data request, the one its grid sends with
the page's form key, repeated from the page for every page of rows, is the
page's reading and stands as evidence. Direct HTTP downloads or another scraper
do not establish what was observed here, nor does a site's REST API called from
a script or a session opened with guessed credentials; never guess credentials.
Do not invent selectors, tokens or page contents.

The MCP server attaches to one existing page and its descendants with
noDefaults:true. Do not request a separate browser, isolated context or new tab.
The machine's browser host owns page lifetime: browser opens and closes sessions;
do not create tabs. Recent real user input temporarily owns control; let the user
finish and inspect the page before retrying.
