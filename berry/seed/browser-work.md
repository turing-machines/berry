---
name: browser-work
description: "Operate the user's Desktop browser: navigate, click, scroll, read pages and capture evidence."
tools:
  - browser
---
Load the computer instructions before running the driver or writing its files:
[[computer-work]]. This reading and its direct tools stay in the current frame.

The browser tool opens a real page in Berry Desktop:
browser {action:"open",url:"https://example.com",title:"Research"}.
Keep the receipt's id and driver WebSocket URL. The id identifies the browser
session for browser {action:"close",session:"<id>"}; the driver URL connects an
automation client. Neither is a CDP targetId or sessionId.

Desktop hosts the page the user sees. Opening requests presentation;
connected:true in browser {action:"list"} establishes its host connection.
A driver waits at most 15 seconds for that host. If Desktop is absent, report
the missing connection. Keep the Browser panel open while working. There is one
driver per browser session: finish or disconnect it before starting another.
After host loss, reconnect explicitly to a connected host.

Use this Playwright recipe to attach to the existing page. It needs Node and
playwright-core, not a separately launched Chromium or an MCP server. Inspect
the workspace first; if the driver package is missing, install it with bash:
```sh
timeout 120s npm install --prefix .browser-driver --no-audit --no-fund playwright-core@1.61.0
```
Write browser-task.mjs with write_file in the workspace root:
```js
import { chromium } from "./.browser-driver/node_modules/playwright-core/index.mjs"

const driver = process.argv[2]
if (!driver) throw new Error("Pass the browser receipt's driver WebSocket URL")
const browser = await chromium.connectOverCDP(driver, {
  noDefaults: true,
  timeout: 20_000,
})
try {
  const page = browser.contexts()[0]?.pages()[0]
  if (!page) throw new Error("The Desktop endpoint has no page")
  page.setDefaultTimeout(15_000)
  page.setDefaultNavigationTimeout(20_000)
  console.log(JSON.stringify({ url: page.url(), title: await page.title() }))
  console.log(await page.locator("body").innerText())
  await page.screenshot({ path: "browser.png" })
} finally {
  await browser.close()
}
```
Run bash with `timeout 90s node browser-task.mjs '<driver URL from receipt>'`.
Read browser.png with read_file to see the page. A successful connection alone
is not task success; inspect the resulting page and the command's exitCode,
stdout and stderr. The finally block disconnects Playwright's CDP connection;
it leaves the Desktop page open. Subsequent scripts reconnect to that same page.

Edit the script's try block for the task, using observed page structure:
- Navigate with page.goto(url,{waitUntil:"domcontentloaded"}).
- Inspect await page.locator("body").ariaSnapshot() or innerText() to find
  controls, then use getByRole, getByLabel or a selector observed in the page.
- Click with await page.getByRole("button",{name:"<observed name>"}).click();
  enter text with a locator's fill() and submit with press("Enter").
- Scroll the document with await page.evaluate(() => window.scrollBy(0,700)).
  For an inner scroll container, use its observed locator's
  evaluate(element => element.scrollBy(0,700)). Wait for the expected new
  content with a locator or waitForFunction using {polling:100,timeout:15000}
  before reading again; a scroll request alone does not establish new content.
- Extract loaded entries with locator.evaluateAll(), deduplicate by their
  observed identity, and save data to a file. Bound collection by a deadline,
  maximum scroll count and consecutive rounds without new entries. Report the
  actual coverage; empty extraction is not evidence that a page has no entries.
- Capture screenshots and verify the visible consequence after an action.

When the user asks to collect through the browser, use the displayed page and
its scrolling or pagination. A search result, direct HTTP download or separate
scraper does not establish what was observed in this browser. Do not invent
selectors, continuation tokens or page contents. Read failures before retrying.

The endpoint exposes one existing page and its descendants. Always attach with
noDefaults:true; use the existing context and page. Creating contexts or tabs,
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
