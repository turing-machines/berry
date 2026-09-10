---
name: browser-work
description: "Operate the user's Desktop browser: navigate, click, scroll, read pages and capture evidence."
tools:
  - browser
---
Load the computer instructions before running the installed driver:
[[../computer-work]]. This reading and its direct tools stay in the current frame.

The browser tool opens a real page in Berry Desktop:
browser {action:"open",url:"https://example.com",title:"Research"}.
Supply an HTTP(S) URL; about:blank and local filesystem paths are not accepted.
Keep the receipt's id and driver WebSocket URL. The id identifies the browser
session for browser {action:"close",session:"<id>"}; the driver URL connects an
automation client. Neither is a CDP targetId or sessionId.

Desktop hosts the page the user sees. Opening requests presentation;
connected:true in browser {action:"list"} establishes its host connection.
A driver waits at most 15 seconds for that host. If Desktop is absent, report
the missing connection. Keep the Browser panel open while working. There is one
driver per browser session: finish or disconnect it before starting another.
After host loss, reconnect explicitly to a connected host.

The Computer supplies the ready driver and its pinned Playwright dependency.
Start it once with spawn:
```json
{"command":"node \"$BERRY_BROWSER_DRIVER\" '<driver URL from receipt>'"}
```
The process emits {ready:true,url,title} after attaching to the existing page.
Keep its process handle. Send one JSON line per command through stdin; each
command has an id and an async JavaScript function body with page supplied:
```json
{"process":"<spawn process>","text":"{\"id\":1,\"code\":\"return await page.locator('body').ariaSnapshot()\"}\n","waitMs":20000}
```
A reply is {id,ok:true,result} or {id,ok:false,error}. Inspect ok, not just the
Computer receipt's exitCode. A command that was dispatched and then failed is
marked indeterminate: inspect the page before repeating a possible mutation.
If the stdin wait returns before the reply, read that same process again without
resending the command. Commands execute serially and share the same attached page.

Use return for values to collect. For a screenshot, send code
`await page.screenshot({path:'browser.png'}); return {path:'browser.png'}`,
then read_file browser.png to see it. Save large datasets as files through code
using `await import('node:fs/promises')`; replies are limited to 1 MiB.
The driver limits each command to 20 seconds by default; timeoutMs may be set
to 1..60000 inside the JSON line alongside id and code. Computer's waitMs only
controls how long stdin observes output; it does not extend the browser command.
Prefer one scroll and one observation per command. If a longer operation is
necessary, set its timeoutMs explicitly, allowing time for every awaited step.
A timeout or lost connection ends this driver rather than running
queued commands on uncertain state. Launch it again when needed. stop ends the
process and disconnects automation; browser {action:"close",session:"<id>"}
closes the actual Desktop page. Installation and driver code are already supplied;
use the process directly.

Send task commands using observed page structure:
- Navigate with page.goto(url,{waitUntil:"domcontentloaded"}).
- Inspect await page.locator("body").ariaSnapshot() or innerText() to find
  controls, then use getByRole, getByLabel or a selector observed in the page.
- A selector count of zero means only that this selector matched nothing. Before
  scrolling again or claiming data is absent, inspect the current page text,
  screenshot and DOM around visible entries. Derive the selector from that DOM;
  familiar site-specific tags may no longer match. An explicit empty/disabled
  state or bounded loading observations must support an absence claim.
- Click with await page.getByRole("button",{name:"<observed name>"}).click();
  enter text with a locator's fill() and submit with press("Enter").
- Scroll the document with await page.evaluate(() => window.scrollBy(0,700)).
  For an inner scroll container, use its observed locator's
  evaluate(element => element.scrollBy(0,700)). Wait for the expected new
  content with a locator or waitForFunction using {polling:100,timeout:15000}
  before reading again; a scroll request alone does not establish new content.
- Extract loaded entries with locator.evaluateAll(), deduplicate by their
  observed identity, and save data directly from the driver using node:fs/promises.
  Persist after each collection step and return its file path, collected count,
  nonempty count and a small sample. Read that file for analysis; do not retype
  the dataset through a model-authored write_file call. Inspect empty extracted
  fields before treating them as neutral or counting them as analyzed records.
  Bound collection by a deadline,
  maximum scroll count and consecutive rounds without new entries. Report the
  actual coverage; empty extraction is not evidence that a page has no entries.
- When selecting by recency, read the publication time as well as title and
  channel; search rank and view count do not establish which item is newest.
- Capture screenshots and verify the visible consequence after an action.

When the user asks to collect through the browser, use the displayed page and
its scrolling or pagination. A search result, direct HTTP download or separate
scraper does not establish what was observed in this browser. Do not invent
selectors, continuation tokens or page contents. Read failures before retrying.

The endpoint exposes one existing page and its descendants. The driver attaches
with noDefaults:true and supplies that page. Creating contexts or tabs,
closing the host application and changing global download policy are unavailable.
Recent real user input temporarily refuses driver commands. Let the user finish,
then inspect the page before retrying an action whose effect is uncertain.

If raw CDP is necessary, send Target.getTargets on the root connection, select
its page target, then send Target.attachToTarget with
{targetId:"<returned targetId>",flatten:true} and NO sessionId on that request.
Use the attach reply's result.sessionId on later page commands. A targetId is
never a sessionId. Match replies by id and fail on every reply.error; for
Runtime.evaluate also check result.exceptionDetails before reading
result.result.value. Ignoring protocol errors previously made failed reads
look like successful collection of zero entries.
