import assert from "node:assert/strict"
import test from "node:test"
import { chromium } from "playwright"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue } from "../processor/invocation.ts"
import { toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"

test("ordinary Computer tools and a browser share the installed terminal: type, resize, reconnect, interrupt and stop", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-terminal-viewer-"))
  const memory = volatileMemory()
  const computer = new ComputerTools(new HostComputer({ root, isolated: false, environment: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root,
    BERRY_NODE: process.execPath, BERRY_TERMINAL: join(import.meta.dirname, "../seed/terminal/main.ts"),
  } }), 1024 * 1024, undefined, false)
  t.after(async () => { await computer.shutdown(); await rm(root, { recursive: true, force: true }) })
  let serial = 0
  const invoke = async (name: string, args: Json) => {
    const tool = computer.tools.find(tool => tool.definition.name === name)!
    return jsonObject(decodeJson(memory.get(await tool.execute(memory, { tool: toolDefinitionAddress(memory, tool.definition), argument: appendValue(memory, args), request: appendValue(memory, { serial: ++serial }), slot: 0 }))!.data()), "receipt")
  }
  const stdout = (receipt: Record<string, Json>): string => (receipt.events as Record<string, Json>[]).map(event => typeof event.stdout === "string" ? event.stdout : "").join("")
  const started = await invoke("spawn", { command: process.platform === "win32" ? '& $env:BERRY_NODE $env:BERRY_TERMINAL' : '"$BERRY_NODE" "$BERRY_TERMINAL"', waitMs: 5000 })
  let ready = stdout(started)
  if (!ready.trim()) ready = stdout(await invoke("stdin", { process: started.process!, waitMs: 5000 }))
  const url = JSON.parse(ready.trim()).url
  assert.equal(typeof url, "string")
  const read = async (value: Json = {}) => {
    const receipt = await invoke("stdin", { process: started.process!, text: JSON.stringify(value), waitMs: 5000 })
    return JSON.parse(stdout(receipt).trim()) as { lines: string[]; cols: number; rows: number; alternate: boolean }
  }
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } })
  const faults: string[] = []
  page.on("pageerror", error => faults.push(String(error)))
  await page.goto(url)
  await page.getByText("Connected · shared keyboard", { exact: true }).waitFor()
  await page.locator(".xterm-helper-textarea").focus()
  await page.keyboard.type("echo HUMAN_TYPED")
  await page.keyboard.press("Enter")
  assert.match((await read()).lines.join("\n"), /HUMAN_TYPED/)
  const agent = await read({ text: "echo AGENT_TYPED", keys: ["Enter"] })
  assert.match(agent.lines.join("\n"), /AGENT_TYPED/)
  await page.getByText("Agent is typing", { exact: true }).waitFor()
  await page.setViewportSize({ width: 850, height: 550 })
  await page.waitForTimeout(100)
  const resized = await read()
  assert.ok(resized.cols < agent.cols)
  await page.reload()
  await page.getByText("Connected · shared keyboard", { exact: true }).waitFor()
  const restored = await read()
  assert.match(restored.lines.join("\n"), /HUMAN_TYPED/)
  assert.match(restored.lines.join("\n"), /AGENT_TYPED/)
  await page.locator(".xterm-helper-textarea").focus()
  await page.keyboard.type("unfinished")
  await read({ keys: ["Ctrl+C"] })
  const resumed = await read({ text: "echo AFTER_INTERRUPT", keys: ["Enter"] })
  assert.match(resumed.lines.join("\n"), /AFTER_INTERRUPT/)
  assert.deepEqual(faults, [])
  await page.screenshot({ path: join(tmpdir(), "berry-shared-terminal.png") })
  await invoke("stop", { process: started.process! })
  await page.getByText("Disconnected · reconnect to the same terminal", { exact: true }).waitFor()
  await assert.rejects(fetch(url))
})
