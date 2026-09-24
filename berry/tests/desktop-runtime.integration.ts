import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { createServer } from "node:http"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const { LocalRuntime } = createRequire(import.meta.url)("../clients/desktop/local-runtime.cjs")
const quote = (word: string): string => `'${word.replace(/'/g, process.platform === "win32" ? "''" : `'"'"'`)}'`

// Run after preparing the actual installed assets with npm run desktop.
test("installed runtime performs a native file task, isolates provider credentials and restores without replay", { timeout: 45000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-installed-"))
  const executable = process.env["BERRY_NODE"] ?? process.execPath
  let calls = 0, chats = 0, steps = 0, completions = 0
  const provider = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    // The machine's own services on its Cloud (the mail inbox's long poll, a GET with no body, and the account profile
    // read) are offered by no fixture here, as a Cloud without them answers; neither is a generation.
    if (request.url?.includes("/api/services/")) {
      response.writeHead(404, { "content-type": "application/json" })
      response.end('{"error":{"code":"service_not_offered"}}')
      return
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(request.headers.authorization, "Bearer fixture-account-token")
    // The recall index embeds the record through the same gateway before the first generation (graph recall,
    // 2026-09-16): one vector per text, in the Cloud bridge's shape, and no inference call counted for it.
    if (request.url?.endsWith("/embeddings")) {
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify((body.texts as string[]).map(() => [1, 0, 0])))
      return
    }
    if (request.url?.endsWith("/decisions")) {
      if (body.questions.covered) completions++
      const answers = Object.fromEntries(Object.entries(body.questions as Record<string, { type: string }>).map(([key, question]) => [key,
        question.type === "score" ? { type: "score", score: 0 } : question.type === "choice" ? { type: "choice", choice: "new" }
          : { type: "noul", noul: key === "covered" ? 1 : 0 }]))
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify({ answers }))
      return
    }
    let output
    calls++
    // Work is a task's: the chat sends the request out with one call and says so in a line, and the task, a session
    // of its own, reads the computer skill and does the work (the chat lists no work skill since 2026-09-20).
    const written = JSON.stringify(body)
    if (!written.includes("You are a task Berry runs for a conversation")) {
      assert.doesNotMatch(written, /computer-work.{0,600}?load: sha256:/, "the chat is offered no work skill")
      output = ++chats === 1
        ? [{ type: "function_call", name: "task", call_id: "send_out", arguments: JSON.stringify({ title: "Local report", request: "Create the local report using the attached computer." }) }]
        : [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "The report is underway." }] }]
    } else if (++steps === 1) {
      const match = /computer-work.{0,600}?load: sha256:([a-f0-9]{12,64})/.exec(written)
      assert.ok(match, "the installed seed publishes the computer descriptor to the task")
      output = [{ type: "function_call", name: "load", call_id: "load_computer", arguments: JSON.stringify({ from: `sha256:${match[1]}` }) }]
    } else if (steps === 2) {
      assert.ok(body.tools.some((tool: { name: string }) => tool.name === "exec"))
      output = [{ type: "function_call", name: "exec", call_id: "run_native", arguments: JSON.stringify({ command: `${process.platform === "win32" ? "& " : ""}${quote(executable)} ${quote(join(directory, "workspace", "task.cjs"))}` }) }]
    } else {
      assert.doesNotMatch(JSON.stringify(body), /service-cache\.bin/, "application caches are not retained as workspace artifacts")
      output = [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Completed the local file task." }] }]
    }
    const result = { id: `response_${calls}`, status: "completed", output, usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } }
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.end(`data: ${JSON.stringify({ type: "response.completed", response: result })}\n\n`)
  })
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve))
  const address = provider.address() as { port: number }
  const runtime = new LocalRuntime({ directory, executable,
    module: process.env["BERRY_TEST_RUNTIME"] ?? resolve("clients/desktop/runtime/runtime-child.cjs"),
    environment: { PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], TEMP: process.env["TEMP"], TMP: process.env["TMP"] },
  })
  mkdirSync(join(directory, "workspace"))
  writeFileSync(join(directory, "workspace", "task.cjs"), 'const fs=require("node:fs"); const path=require("node:path"); fs.mkdirSync(process.env.LOCALAPPDATA,{recursive:true}); fs.writeFileSync(path.join(process.env.LOCALAPPDATA,"service-cache.bin"),"cache"); fs.writeFileSync("report.txt", "native task: "+(process.env.BERRY_CLOUD_TOKEN ?? process.env.FIXTURE_KEY ?? "no provider credential")); console.log("saved report.txt")')
  const gateway = `http://127.0.0.1:${address.port}/api/inference`
  const configuration = { directory, executable, model: "fixture", gateway, credentials: { BERRY_CLOUD_TOKEN: "fixture-account-token" },
    catalog: JSON.stringify({ providers: { fixture: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: gateway } }, models: {
      fixture: { provider: "fixture", wire: "fixture/test", max_output: 4096, context: 128000 },
      decision: { provider: "fixture", wire: "fixture/decision", class: "classifier", context: 32000, modalities: { input: ["text"], output: [] } },
    } }) }
  try {
    const [origin, same] = await Promise.all([runtime.start(configuration), runtime.start(configuration)])
    assert.equal(origin, same, "concurrent startup owns one backend")
    const response = await fetch(`${origin}/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: [{ kind: "text", text: "Create the local report using the attached computer." }] }), signal: AbortSignal.timeout(20000) })
    assert.equal(response.status, 202, await response.text())
    // The chat becomes idle while its task runs. Wait for the task's verified return, which reaches the person as it
    // stands and wakes no chat generation, not just the root's activity indicator.
    for (let at = 0; ; at++) {
      const state = await (await fetch(`${origin}/state`)).json() as { busy: boolean; failure?: string }
      const sessions = await (await fetch(`${origin}/sessions`)).json() as { kind: string; status: string; busy: boolean; failed?: boolean }[]
      assert.equal(state.failure, undefined)
      assert.ok(sessions.every(session => !session.failed), `the installed task must succeed: ${JSON.stringify(sessions)}`)
      if (!state.busy && chats === 2 && completions === 1 && sessions.some(session => session.kind === "task") && sessions.every(session => !session.busy && session.status === "terminal")) break
      assert.ok(at < 200, `the accepted input settles within the runtime test bound: ${JSON.stringify({ calls, chats, steps, completions, state, sessions })}`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(readFileSync(join(directory, "workspace", "report.txt"), "utf8"), "native task: no provider credential")
    const head = (await (await fetch(`${origin}/state`)).json() as { head: string }).head
    await runtime.stop()
    await assert.rejects(fetch(`${origin}/state`))
    const restarted = await runtime.start(configuration)
    assert.equal((await (await fetch(`${restarted}/state`)).json() as { head: string }).head, head)
    assert.equal(calls, 5, "two generations of the chat and three of the task; restart does not replay the user's request or call the provider")
    assert.equal(chats, 2, "the task's passed return reaches the person as it stands and wakes no chat generation")
    assert.equal(completions, 1, "the task returns only after its completion classifier approves")
    assert.equal(readFileSync(join(directory, "workspace", "report.txt"), "utf8"), "native task: no provider credential")
  } finally {
    await runtime.stop()
    await new Promise<void>(resolve => provider.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  }
})
