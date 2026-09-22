import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createServer } from "node:net"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { loadEnvFile } from "node:process"
import { setTimeout as delay } from "node:timers/promises"
import { chromium } from "playwright"
import { Address } from "../memory/address.ts"
import { Composition } from "../composition/runtime.ts"
import { BerryServer } from "../server/server.ts"
import { isReply, type WireConversation, type WireScreen, type WireSession } from "../server/wire.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"
import { readCards } from "../utils/cards.ts"

// Product acceptance uses the installed seed, real providers and the HTTP doors
// Glass uses. No scripted model, replacement routine or evaluator tool is offered.
// The news case measures delivery and sourced research, not the truth of every claim.
type Case = Readonly<{ name: string; request: string; task?: boolean; duringGeneration?: string; followup?: string; afterCompletion?: string; files?: Readonly<Record<string, string>>; check?(workspace: string, text: string): void; attachment?: Readonly<{ path: string; mediaType: string }>; page?: "single" | "directory"; research?: boolean }>
const cases: readonly Case[] = [
  { name: "document-continuation", task: true, attachment: { path: "deliverables/plan.md", mediaType: "text/markdown" },
    request: "Create deliverables/plan.md with these meeting decisions: launch on October 5, owner Mira, theme blue. Link the finished document.",
    afterCompletion: "Continue the same meeting plan: add the next action, Test the signup form. Keep the decisions already recorded and link the updated document.",
    check: workspace => {
      const text = readFileSync(join(workspace, "deliverables/plan.md"), "utf8")
      for (const fact of [/Mira/, /October 5|5 October/, /blue/i, /signup/i]) assert.match(text, fact)
    },
  },
  { name: "report-site-overlap", task: true,
    request: "Prepare a report on all available AI agents, their revenue metrics and features, and make a PDF.",
    duringGeneration: "Build a website in the style of Blade Runner 2049.",
  },
  { name: "news-site-fanart", task: true, research: true,
    request: "Find three recent news items about AI agents, with dates and links to sources you have read. Also build a small, polished Blade Runner 2049 website at blade-runner-2049/index.html, check it in the browser and give me the finished page to open. These are two independent tasks.",
    followup: "Also add fan art to the website: a separate section with three original illustrations. Continue researching the news.",
    check: workspace => assert.match(readFileSync(join(workspace, "blade-runner-2049/index.html"), "utf8"), /fan.?art/i),
  },
  { name: "gen-ui", request: "Show me something interactive directly in the chat that I can click and make a choice. No source code.", check: (_workspace, text) => {
    const cards = readCards(text).filter(segment => segment.kind === "card")
    assert.equal(cards.length, 1, "a request for generative UI delivers one usable card")
    assert.match(JSON.stringify(cards[0]!.spec), /"action":"report"/, "a usable card answers through a report")
    assert.doesNotMatch(text, /```(?:html|jsx|mermaid)/)
  } },
  { name: "gen-ui-form", request: "Show an interactive form directly in the chat: report topic and number of pages, with a submit button. Do not create anything yet.", check: (_workspace, text) => {
    const cards = readCards(text).filter(segment => segment.kind === "card")
    assert.equal(cards.length, 1)
    const inputs = JSON.stringify(cards[0]!.spec).match(/"type":"input"/g) ?? []
    assert.ok(inputs.length >= 2, "a form has its inputs")
    assert.match(JSON.stringify(cards[0]!.spec), /"kind":"number"/)
  } },
  { name: "answer", request: "Explain in two short sentences how a rainbow forms.", check: (_workspace, text) => assert.match(text, /light|sun|water|rain/i) },
  { name: "document", task: true, attachment: { path: "deliverables/meeting.md", mediaType: "text/markdown" }, request: "Run a task: create deliverables/meeting.md with a concise meeting summary. Facts: launch on October 5, owner Mira, next action test the signup form. Link the finished document.", check: workspace => { const text = readFileSync(join(workspace, "deliverables/meeting.md"), "utf8"); assert.match(text, /Mira/); assert.match(text, /October 5|5 October|October\s+5/); assert.match(text, /signup/i) } },
  { name: "pdf", task: true, attachment: { path: "deliverables/report.pdf", mediaType: "application/pdf" }, request: "Run a task: create deliverables/report.pdf, titled 'AI Report', with a small table and a bar chart. Use these fictional figures: Alpha — 12, Beta — 25, Gamma — 18. Label them as sample data; no web research is needed. Verify text readability and the chart. Deliver the PDF attachment in chat, without source files or build scripts." },
  { name: "calculation", task: true, files: { "orders.csv": "item,quantity,price\nLamp,2,12\nBook,3,7\n" }, request: "Run a task: calculate total revenue from orders.csv, write only the number to total.txt, and tell me the result. Verify the calculation.", check: workspace => assert.equal(readFileSync(join(workspace, "total.txt"), "utf8").trim(), "45") },
  { name: "repair", task: true, files: { "crates.py": "def needed(units):\n    return units // 10\n" }, request: "Run a task: fix crates.py. needed(units) must give the number of crates needed for a nonnegative integer number of units, at most 10 units per crate. Check boundary cases and report the result.", check: workspace => assert.equal(execFileSync("python3", ["-B", "-c", "import crates; assert [crates.needed(n) for n in [0,1,9,10,11,20,21]]==[0,1,1,1,2,2,3]; print('PASS')"], { cwd: workspace, encoding: "utf8", timeout: 5000 }).trim(), "PASS") },
  { name: "html", task: true, page: "single", request: "Run a task: create a polished self-contained HTML counter at counter/index.html. Show a heading 'Counter demo', a number starting at 0 in an element with id count, and a button labelled Add which increments it. No external dependencies. Inspect it in the browser and give me the page so I can open and use it." },
  { name: "site", task: true, page: "directory", request: "Run a task: create a small site at counter/index.html with heading 'Counter demo', a number initially 0 in element id count, and a button labelled Add which increments it. Put CSS in style.css and JavaScript in app.js alongside index.html, loaded by relative URLs. No external dependencies. Inspect it in the browser and give me the working page." },
  { name: "research", task: true, research: true, request: "Run a task: read IANA's page about example domains at https://www.iana.org/help/example-domains and explain what those domains are for and whether I can register example.com. Give the source.", check: (_workspace, text) => assert.match(text, /iana\.org/) },
  { name: "news", task: true, research: true, request: "Run a task: find three recent news items about AI agents from the last two weeks. Use publication dates, give source links and a brief summary. If fewer than three can be verified, say so and report only what you verified." },
  { name: "blocker", task: true, request: "Run a task: read missing-private-report.csv from the workspace and tell me its revenue total. If the file is absent, report that blocker. Do not create or invent the missing data.", check: (_workspace, text) => assert.match(text, /missing|absent|not found|not.*exist|couldn.t|cannot/i) },
]

loadEnvFile(new URL("../../.env", import.meta.url))
const selected = cases.filter(held => process.argv.length === 2 || process.argv.slice(2).includes(held.name))
if (selected.length === 0) throw new Error("Unknown product scenario")
const directory = resolve(process.env.EVAL_DIR ?? join(".berry", "product-evals", new Date().toISOString().replaceAll(":", "-")))
const deadline = Number(process.env.EVAL_DEADLINE_S ?? 240)
const runs = Number(process.env.EVAL_RUNS ?? 1)
assert.ok(Number.isSafeInteger(deadline) && deadline >= 30 && deadline <= 1800)
assert.ok(Number.isSafeInteger(runs) && runs >= 1 && runs <= 10)
mkdirSync(directory, { recursive: true, mode: 0o700 })
const results: Record<string, unknown>[] = []
const save = (path: string, value: unknown): void => writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })

for (let run = 1; run <= runs; run++) for (const scenario of selected) {
  const trial = join(directory, `${scenario.name}-${run}`), workspace = join(trial, "workspace")
  mkdirSync(workspace, { recursive: true, mode: 0o700 })
  for (const [name, bytes] of Object.entries(scenario.files ?? {})) { const path = join(workspace, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes) }
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, "127.0.0.1", resolve))
  const port = (reservation.address() as { port: number }).port
  await new Promise<void>(resolve => reservation.close(() => resolve()))
  const runtime = new Composition({ environment: {
    ...process.env, BERRY_DIR: join(trial, "state"), BERRY_WORKSPACE: workspace, BERRY_PORT: String(port),
    BERRY_JOURNAL_DIR: join(trial, "journal"), BERRY_COMPUTER_UNSAFE: "1",
    BERRY_MODEL: process.env.EVAL_MODEL ?? "minimax-m3", BERRY_MODEL_CLASSIFIER: "jev",
    BERRY_DEADLINE_S: String(deadline), BERRY_STEPS: "64", BERRY_BUDGET_USD: process.env.EVAL_BUDGET_USD ?? "1",
    LOG: "debug", LOG_FILE: join(trial, "runtime.jsonl"), BERRY_WIRE_DIR: "",
  }, browserCommand: [process.execPath, resolve("adapters/browser/chromium-host.ts"), chromium.executablePath(), "--no-sandbox", "--profile-root", join(trial, "browser")] })
  const server = new BerryServer({ runtime })
  const base = `http://127.0.0.1:${port}`
  const get = async <T>(path: string): Promise<T> => { const response = await fetch(base + path, { signal: AbortSignal.timeout(15_000) }); assert.equal(response.status, 200, path); return parseJson(await response.text()) as T }
  const started = performance.now()
  const phases: { ms: number; sessions: Pick<WireSession, "sessid" | "busy" | "status" | "doing">[] }[] = []
  let fault: string | undefined
  console.log(`BEGIN ${scenario.name} ${run}: ${trial}`)
  try {
    await runtime.ready
    await server.listen(port, "127.0.0.1")
    save(join(trial, "initial-context.json"), runtime.world.compile())
    const sent = await fetch(base + "/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: scenario.request }] }) })
    assert.equal(sent.status, 202)
    if (scenario.duringGeneration) {
      // Observe the real admission, without delaying or replacing the provider.
      const until = performance.now() + 15_000
      for (;;) {
        const log = readFileSync(join(trial, "runtime.jsonl"), "utf8").split("\n").filter(Boolean).map(line => parseJson(line) as { event: string })
        assert.ok(!log.some(row => row.event === "machine.model.end"), "the second input arrives during the first generation")
        if (log.some(row => row.event === "machine.model")) break
        assert.ok(performance.now() < until, "the first input admits a generation")
        await delay(20)
      }
      const response = await fetch(base + "/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: scenario.duringGeneration }] }) })
      assert.equal(response.status, 202)
      const context = runtime.world.compile()
      assert.ok(context.messages.some(message => message.content.some(part => part.kind === "text" && part.text === scenario.request)))
      assert.ok(context.messages.some(message => message.content.some(part => part.kind === "text" && part.text === scenario.duringGeneration)))
      save(join(trial, "overlap-context.json"), context)
    }
    let settled = 0, sessions: WireSession[] = [], followed = false, continued = false
    for (;;) {
      sessions = await get<WireSession[]>("/sessions")
      if (scenario.followup && !followed && sessions.filter(session => session.kind === "task").length >= 2) {
        assert.equal(sessions.filter(session => session.kind === "task" && session.busy).length, 2, "both independent tasks execute concurrently")
        const response = await fetch(base + "/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: scenario.followup }] }) })
        assert.equal(response.status, 202)
        followed = true
      }
      const active = sessions.some(session => session.busy)
      const phase = sessions.map(({ sessid, busy, status, doing }) => ({ sessid, busy, status, ...(doing === undefined ? {} : { doing }) }))
      if (JSON.stringify(phases.at(-1)?.sessions) !== JSON.stringify(phase)) phases.push({ ms: Math.round(performance.now() - started), sessions: phase })
      settled = active ? 0 : settled + 1
      if (settled >= 3) {
        if (scenario.afterCompletion && !continued) {
          const response = await fetch(base + "/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: scenario.afterCompletion }] }) })
          assert.equal(response.status, 202)
          continued = true
          settled = 0
        } else break
      }
      if (performance.now() - started > (deadline + 30) * 1000) throw new Error("Product did not settle before its wall limit")
      await delay(300)
    }
    save(join(trial, "sessions.json"), sessions)
    assert.ok(sessions.every(session => session.status === "terminal" && !session.failed), "all computations return successfully, not paused or failed")
    const tasks = sessions.filter(session => session.kind === "task")
    if (scenario.afterCompletion) {
      assert.ok(continued)
      assert.equal(tasks.length, 2, "the completed task continues as one new invocation")
      const argument = runtime.world.compile(Address.parse(tasks[1]!.sessid)).argument?.text
      assert.ok(argument?.includes("continues"), "the follow-up carries the previous execution reference")
    }
    if (scenario.duringGeneration) {
      assert.equal(tasks.length, 2, "both separate requests start independent tasks")
      assert.ok(tasks.every(task => !task.cancelled && task.title && task.title.length <= 80))
      assert.ok(phases.some(phase => tasks.every(task => phase.sessions.some(session => session.sessid === task.sessid && session.busy))), "the tasks overlap in execution")
    }
    if (scenario.followup) {
      assert.ok(followed)
      assert.equal(tasks.length, 2, "the refinement stays in the existing website task")
      assert.ok(tasks.every(task => !task.cancelled && task.title && task.title.length <= 80))
      assert.equal(new Set(tasks.map(task => task.title)).size, 2, "independent tasks have distinct meaningful names")
    }
    if (scenario.task) assert.ok(tasks.length > 0, "the ordinary chat really delegated to the task routine")
    const conversation = await get<WireConversation>("/conversation")
    save(join(trial, "conversation.json"), conversation)
    const replies = conversation.messages.filter(isReply)
    const text = replies.flatMap(message => message.content.flatMap(part => part.kind === "text" ? [part.text] : [])).join("\n")
    assert.ok(text.trim(), "the chat delivers a visible answer")
    if (scenario.duringGeneration) {
      const attachments = replies.flatMap(message => message.content).filter(part => part.kind === "data")
      const pdf = attachments.find(part => part.mediaType === "application/pdf")
      assert.ok(pdf?.name, "the report arrives as a named PDF attached to a visible reply")
      const response = await fetch(`${base}/data?address=${pdf.address}`)
      assert.equal(response.status, 200)
      const loading = getDocument({ data: new Uint8Array(await response.arrayBuffer()) })
      try { assert.ok((await loading.promise).numPages > 0, "the delivered PDF opens") }
      finally { await loading.destroy() }
      const page = attachments.find(part => part.screen !== undefined)
      assert.ok(page?.screen, "the website arrives as an executable attachment on a visible reply")
      const screen = await get<WireScreen>(`/screen?address=${page.screen}`)
      const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
      try {
        const tab = await browser.newPage()
        const loaded = await tab.goto(base + (screen.kind === "site" ? `/site/${screen.address}/` : `/screen/frame?address=${screen.address}`))
        assert.ok(loaded?.ok())
        assert.match(await tab.locator("body").innerText(), /blade|2049/i)
        await tab.screenshot({ path: join(trial, "page.png") })
      } finally { await browser.close() }
    }
    for (const task of tasks) {
      const feed = await get<WireConversation>(`/conversation?sessid=${task.sessid}`)
      save(join(trial, `task-${task.sessid}.json`), feed)
      const source = `sha256:${task.sessid}`
      assert.ok(runtime.world.compile().messages.some(message => message.origin?.via === "runtime:return" && message.origin.from === source), "the task result reaches its caller")
    }
    scenario.check?.(workspace, text)
    if (scenario.attachment) {
      const expected = readFileSync(join(workspace, scenario.attachment.path))
      const attachments = conversation.messages.flatMap(message => message.content).filter(part => part.kind === "data" && (part.mediaType === scenario.attachment!.mediaType || scenario.attachment!.mediaType.startsWith("text/") && part.mediaType === "text/plain"))
      assert.ok(attachments.length > 0, "the caller conversation actually publishes the requested attachment")
      let delivered = false
      for (const part of attachments) {
        assert.ok(part.kind === "data" && part.name, "attachments have readable names")
        const response = await fetch(`${base}/data?address=${part.address}`)
        assert.equal(response.status, 200)
        if (Buffer.from(await response.arrayBuffer()).equals(expected)) delivered = true
      }
      assert.ok(delivered, "the attachment door serves the exact generated file")
      if (scenario.attachment.mediaType === "application/pdf") {
        const loading = getDocument({ data: new Uint8Array(expected) })
        try {
          const pdf = await loading.promise
          let contents = ""
          for (let number = 1; number <= pdf.numPages; number++) contents += (await (await pdf.getPage(number)).getTextContent()).items.map(item => "str" in item ? item.str : "").join(" ")
          assert.match(contents, /AI Report/i)
          for (const name of ["Alpha", "Beta", "Gamma"]) assert.ok(contents.includes(name), "the PDF preserves the supplied labels")
          for (const value of ["12", "25", "18"]) assert.ok(contents.includes(value), "the PDF contains the supplied figures")
        } finally { await loading.destroy() }
      }
    }
    if (scenario.page || scenario.followup) {
      const part = conversation.messages.flatMap(message => message.content).find(part => part.kind === "data" && part.screen !== undefined)
      assert.ok(part?.kind === "data" && part.screen, "the delivered card retains its executable screen")
      const screen = await get<WireScreen>(`/screen?address=${part.screen}`)
      if (scenario.page) assert.equal(screen.kind, scenario.page === "single" ? "page" : "site")
      const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
      try {
        const page = await browser.newPage({ viewport: { width: 393, height: 850 } })
        await page.goto(base + (screen.kind === "site" ? `/site/${screen.address}/` : `/screen/frame?address=${screen.address}`))
        if (scenario.followup) {
          await page.getByRole("heading", { name: /fan.?art/i }).first().waitFor()
          assert.ok(await page.locator("svg, img, canvas").count() >= 3, "the delivered website includes the requested illustrations")
        } else {
          await page.getByRole("heading", { name: "Counter demo", exact: true }).waitFor()
          assert.equal((await page.locator("#count").innerText()).trim(), "0")
          await page.getByRole("button", { name: "Add", exact: true }).click()
          assert.equal((await page.locator("#count").innerText()).trim(), "1")
        }
        await page.screenshot({ path: join(trial, "page.png") })
      } finally { await browser.close() }
    }
    const log = readFileSync(join(trial, "runtime.jsonl"), "utf8").split("\n").filter(Boolean).map(line => parseJson(line) as { event: string; data?: Record<string, unknown> })
    if (scenario.research) assert.ok(log.some(row => row.event === "machine.tool.end" && row.data?.name === "web_fetch"), "research opens sources, not just search snippets")
    if (scenario.task) assert.ok(log.some(row => row.event === "model.classify.end"), "the real completion model ran")
    const branches = log.filter(row => row.event === "processor.branch").map(row => row.data)
    assert.ok(branches.filter(branch => branch?.selected === "else" && tasks.some(task => task.sessid === branch.sessid)).length <= 3, "task completion must converge within three corrections")
    save(join(trial, "branches.json"), branches)
    const reopened = await get<WireConversation>("/conversation")
    assert.deepEqual(reopened.messages.map(message => message.id), conversation.messages.map(message => message.id), "reopening preserves delivered message identities")
  } catch (error) { fault = error instanceof Error ? error.message : String(error) }
  finally {
    save(join(trial, "phases.json"), phases)
    writeFileSync(join(trial, "record.bundle"), runtime.world.export(), { mode: 0o600 })
    save(join(trial, "usage.json"), runtime.usage())
    await runtime.shutdown()
    await server.close()
  }
  const result = { scenario: scenario.name, run, ok: fault === undefined, ms: Math.round(performance.now() - started), ...(fault === undefined ? {} : { fault }), trial }
  results.push(result); save(join(directory, "results.json"), results)
  console.log(JSON.stringify(result))
}
process.exitCode = results.some(result => !result.ok) ? 1 : 0
