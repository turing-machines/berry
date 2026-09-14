import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"
import { Memory } from "../memory/memory.ts"
import { ProcessAttachment } from "../world/process-attachment.ts"
import { hostPlatform } from "../adapters/computer/host-platform.ts"
import { ComputerTools } from "../world/computer-tools.ts"

const quote = (word: string): string => `'${word.replace(/'/g, process.platform === "win32" ? "''" : `'"'"'`)}'`
let serial = 0
const node = (root: string, script: string): string => {
  const file = join(root, `task-${++serial}.cjs`)
  writeFileSync(file, script)
  return `${process.platform === "win32" ? "& " : ""}${quote(process.env["BERRY_NODE"] ?? process.execPath)} ${quote(file)}`
}
const stdout = (events: readonly { kind: string; bytes?: Uint8Array }[]): string => events.filter(event => event.kind === "stdout").map(event => new TextDecoder().decode(event.bytes!)).join("")
const environment = (): Record<string, string | undefined> => ({ PATH: process.env["PATH"], SystemRoot: process.env["SystemRoot"], TEMP: process.env["TEMP"], TMP: process.env["TMP"], ELECTRON_RUN_AS_NODE: process.env["ELECTRON_RUN_AS_NODE"] })

test("native Computer and Files share paths, Unicode bytes, exit status and portable journal identities", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry native "))
  const computer = new HostComputer({ root, isolated: false, journal: join(root, "journal"), environment: environment() })
  const files = new FileSystem({ root, confinement: false })
  const identity = `${"a".repeat(64)}:0`
  try {
    const process = await computer.spawn({ request: identity, command: node(root, 'require("node:fs").writeFileSync("hello.txt", "Unicode \u4e16\u754c"); console.log("Unicode \u4e16\u754c"); process.exitCode=7') }, new AbortController().signal)
    const result = await new ProcessAttachment(process, 1_000_000).observe(15000, undefined, "exit")
    assert.equal(result.state, "exited")
    assert.match(stdout(result.events), /Unicode \u4e16\u754c/)
    assert.equal(result.events.find(event => event.kind === "exit")?.code, 7)
    assert.equal(new TextDecoder().decode(await (await files.read("hello.txt") as { read(): Promise<Uint8Array> }).read()), "Unicode \u4e16\u754c")
    assert.equal(readFileSync(join(process.journal!, "out"), "utf8").trim(), "Unicode \u4e16\u754c")
    const attached = await computer.attach(identity, new AbortController().signal)
    assert.ok(attached)
    const replay = await new ProcessAttachment(attached, 1_000_000).observe(5000, undefined, "exit")
    assert.equal(stdout(replay.events), stdout(result.events))
    assert.equal(replay.events.find(event => event.kind === "exit")?.code, 7)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("Python document output retains Unicode independently of the host console codepage", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-python-text-"))
  const computer = new HostComputer({ root, isolated: false, environment: environment() })
  try {
    const command = node(root, `const {spawnSync}=require("node:child_process"); const result=spawnSync(${JSON.stringify(process.platform === "win32" ? "python" : "python3")}, ["-c", "import sys; print('Unicode \u4e16\u754c \u2211'); print('Error \u2211', file=sys.stderr)"], {stdio:"inherit"}); if(result.error) throw result.error; process.exitCode=result.status`)
    const child = await computer.spawn({ request: "unicode-document", command }, new AbortController().signal)
    const result = await new ProcessAttachment(child, 1_000_000).observe(15000, undefined, "exit")
    assert.equal(result.events.find(event => event.kind === "exit")?.code, 0)
    assert.match(stdout(result.events), /Unicode \u4e16\u754c \u2211/)
    assert.match(result.events.flatMap(event => event.kind === "stderr" ? [new TextDecoder().decode(event.bytes)] : []).join(""), /Error \u2211/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("native process input and stop work without a POSIX-only command dependency", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-native-input-"))
  const computer = new HostComputer({ root, isolated: false, terminationGraceMs: 100, environment: environment() })
  const attachments: ProcessAttachment[] = []
  try {
    const input = await computer.spawn({ request: "input", command: node(root, 'process.stdin.pipe(process.stdout)') }, new AbortController().signal)
    const attachment = new ProcessAttachment(input, 1_000_000)
    attachments.push(attachment)
    await input.write(new TextEncoder().encode("typed bytes\n"))
    await input.close()
    const echoed = await attachment.observe(15000, undefined, "exit")
    assert.equal(echoed.state, "exited")
    assert.equal(stdout(echoed.events).trim(), "typed bytes")
    const running = await computer.spawn({ request: "tree", command: node(root, 'const p=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); require("node:fs").writeFileSync("child.pid",String(p.pid)); setInterval(()=>{},1000)') }, new AbortController().signal)
    const held = new ProcessAttachment(running, 1_000_000)
    attachments.push(held)
    const until = performance.now() + 15000
    while (!existsSync(join(root, "child.pid")) && performance.now() < until) await new Promise(resolve => setTimeout(resolve, 50))
    const pid = Number(readFileSync(join(root, "child.pid"), "utf8"))
    await running.stop()
    assert.equal((await held.observe(5000, undefined, "exit")).state, "exited")
    const live = (): boolean => {
      try {
        process.kill(pid, 0)
        if (process.platform === "linux" && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"))) return false
        return true
      } catch { return false }
    }
    const deadline = performance.now() + 5000
    while (live() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(live(), false, "stop ends the child tree, not only the command shell")
  } finally {
    await Promise.all(attachments.map(attachment => attachment.stop()))
    rmSync(root, { recursive: true, force: true })
  }
})

test("native storage publishes immutable blocks and restores the selected head", () => {
  const root = mkdtempSync(join(tmpdir(), "berry-native-storage-"))
  try {
    const memory = new Memory(new FileStorage(join(root, "blocks")))
    const first = memory.append(new TextEncoder().encode("first"), [])
    const second = memory.append(new TextEncoder().encode("second"), [first])
    const heads = new FileHead(root)
    assert.equal(heads.compareExchange(undefined, first), true)
    assert.equal(heads.compareExchange(first, second), true)
    assert.equal(new FileHead(root).read()?.toString(), second.toString())
    assert.equal(new TextDecoder().decode(new Memory(new FileStorage(join(root, "blocks"))).get(second)?.data()), "second")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("the offered command language is supplied by the platform, never inferred by the processor", () => {
  const platform = hostPlatform(process.platform, environment())
  const tools = new ComputerTools({ description: platform.description, spawn: async () => { throw new Error("unused") } }, 1024)
  assert.ok(tools.tools.find(tool => tool.definition.name === "exec")?.definition.description.includes(platform.description))
  assert.equal(tools.tools.some(tool => tool.definition.name === "bash"), false)
  assert.throws(() => hostPlatform("aix", {}), /Unsupported host platform/)
})
