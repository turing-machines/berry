import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { HostComputer } from "../host-computer.ts"
import { resetContainerResources } from "./docker-reset.ts"
import { FileSystem } from "../file-system.ts"
import { DOCKER_WIRE_BYTES, packFile, unpackFile } from "./docker-file-value.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { ComputerLaunch, ComputerProcess } from "../../../world/computer.ts"

/** Image entrypoint, executed only inside the sandbox as its unprivileged user. */
async function* lines(): AsyncGenerator<string> {
  let pending = ""
  process.stdin.setEncoding("utf8")
  for await (const chunk of process.stdin) {
    pending += chunk
    if (Buffer.byteLength(pending) > DOCKER_WIRE_BYTES) throw new Error("Docker request exceeded its bound")
    let at: number
    while ((at = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); yield line }
  }
  if (pending) throw new Error("incomplete Docker request")
}
const send = async (value: unknown): Promise<void> => {
  const line = JSON.stringify(value) + "\n"
  if (Buffer.byteLength(line) > DOCKER_WIRE_BYTES) throw new Error("Docker response exceeded its bound")
  await new Promise<void>((resolve, reject) => process.stdout.write(line, error => error ? reject(error) : resolve()))
}
const input = lines()
// A line finds the image's browsers where the image put them: Playwright reads PLAYWRIGHT_BROWSERS_PATH, and without
// it looked under HOME (dev tape 2026-09-21: `ls ~/.cache/ms-playwright`, then `find` for /opt/playwright/chromium-1237).
const computer = () => new HostComputer({ root: "/workspace", isolated: false, environment: { HOME: "/workspace", TMPDIR: "/tmp", PATH: "/usr/local/bin:/usr/bin:/bin",
  BERRY_NODE: process.execPath, BERRY_MCP_CLIENT: process.env.BERRY_MCP_CLIENT, BERRY_BROWSER_SERVER: process.env.BERRY_BROWSER_SERVER, BERRY_TERMINAL: process.env.BERRY_TERMINAL,
  PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
}, journal: "/tmp/berry-journal", journalBytes: 4 * 1024 * 1024 })
if (process.argv[2] === "files") {
  const files = new FileSystem({ root: "/workspace", confinement: "/" })
  await send({ ready: true })
  let previous = 0
  for await (const line of input) {
    const request = parseJson(line, { repair: false }) as { id: number; args: Record<string, unknown> }
    if (!request || !Number.isSafeInteger(request.id) || request.id <= previous || !request.args || typeof request.args !== "object") throw new Error("invalid Docker file request")
    previous = request.id
    const args = request.args
    let result: unknown
    try {
      if (args.op === "reset") { await resetContainerResources(); result = null }
      else if (args.op === "attached") result = computer().attached()
      else if (args.op === "facts") result = computer().facts ?? null
      else if (args.op === "survey" && Number.isSafeInteger(args.entries) && Number(args.entries) > 0 && Number(args.entries) <= 10_000) result = await files.survey(Number(args.entries))
      else if (typeof args.path !== "string" || !args.path || args.path.length > 4096) throw new Error("invalid Docker file path")
      else if (args.op === "read") { const value = await files.read(args.path); result = value ? await packFile(value) : null }
      else if (args.op === "write") { await files.write(args.path, unpackFile(args.value)); result = null }
      else if (args.op === "stat") result = await files.stat(args.path) ?? null
      else if (args.op === "list") result = await files.list(args.path) ?? null
      else throw new Error("invalid Docker file operation")
      await send({ id: request.id, value: result })
    } catch (error) { await send({ id: request.id, error: error instanceof Error ? error.message : "Docker file operation failed" }) }
  }
} else if (process.argv[2] === "process") {
  const first = await input.next()
  if (first.done) throw new Error("Docker bridge request absent")
  const args = parseJson(first.value) as Record<string, unknown>
  const launch = args as unknown as ComputerLaunch
  if (typeof launch.request !== "string" || !/^[0-9a-f]{64}:\d{1,16}$/.test(launch.request)) throw new Error("invalid Docker process identity")
  if (args.attach !== true && (typeof launch.command !== "string" || launch.command.length > 1_048_576)) throw new Error("invalid Docker launch")
  const host = computer()
  const lifetime = new AbortController()
  let held: ComputerProcess | undefined
  try {
    if (args.attach === true) held = await host.attach(launch.request, lifetime.signal)
    else {
      // A duplicate or uncertain dispatch attaches to evidence; it never wipes a journal and reruns.
      mkdirSync("/tmp/berry-claims", { recursive: true })
      const claim = `/tmp/berry-claims/${launch.request}`
      const digest = createHash("sha256").update(JSON.stringify([launch.command, launch.cwd ?? null, Object.entries(launch.environment ?? {}).sort(([a], [b]) => a.localeCompare(b))])).digest("hex")
      let fresh = false
      try { writeFileSync(claim, digest, { flag: "wx", mode: 0o600 }); fresh = true }
      catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error }
      if (!fresh && readFileSync(claim, "utf8") !== digest) throw new Error("Docker request identity has different launch arguments")
      held = fresh ? await host.spawn(launch, lifetime.signal) : await host.attach(launch.request, lifetime.signal)
    }
    if (!held) throw new Error("Docker dispatch is uncertain; refusing to rerun")
    await send({ ready: { cwd: held.cwd, journal: held.journal, attached: held.attached === true } })
    const processEvents = (async () => {
      for await (const event of held!.events()) await send({ event: event.kind === "exit" ? event : { kind: event.kind, base64: Buffer.from(event.bytes).toString("base64") } })
    })()
    const failed = (): void => { lifetime.abort(); process.stdin.destroy() }
    processEvents.catch(failed)
    let pending = 0
    for await (const line of input) {
      const message = parseJson(line) as { id: number; op: string; base64?: string }
      if (!Number.isSafeInteger(message.id) || ++pending > 64) throw new Error("invalid Docker process request")
      void (async () => {
        try {
          let value: unknown = null
          if (message.op === "write" && typeof message.base64 === "string") value = await held!.write(Buffer.from(message.base64, "base64"), lifetime.signal)
          else if (message.op === "close") await held!.close()
          else if (message.op === "stop") await held!.stop()
          else if (message.op === "status") value = await held!.status?.() ?? null
          else throw new Error("invalid Docker process operation")
          await send({ id: message.id, value })
        } catch (error) { await send({ id: message.id, error: error instanceof Error ? error.message : "Docker process operation failed" }) }
        finally { pending-- }
      })().catch(failed)
    }
  } catch (error) {
    if (held) await held.stop()
    await send({ fatal: error instanceof Error ? error.message : "Docker process failed" })
  } finally { held?.release(); process.exit(0) }
} else throw new Error("invalid Docker bridge mode")
