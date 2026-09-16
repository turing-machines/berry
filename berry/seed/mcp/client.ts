import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseJson } from "../../utils/parse-json.cjs"
import { errorMessage } from "../../utils/errors.cjs"
import { decodeBase64 } from "../../utils/base64.ts"
import { isJsonObject, type Json } from "../../utils/json.ts"

const WIRE_BYTES = 16 * 1024 * 1024
const INPUT_BYTES = 1024 * 1024
// Within the Computer receipt's inline bound (512 KiB) with room for the receipt's own escaping, so a reply within this
// bound always rests inline. At 48 KiB, 94 % of page snapshots measured on WebArena (2026-09-15, 240 of them) fit; the
// 6 % were the grids the tasks are about (the 200-row orders grid is 237 KB), and each click on one cost a generation
// for a snapshot that came back as a 4 KB preview. At 256 KiB such a page rode whole, and the window grew three to
// four times with no fewer generations (run 16, 2026-09-16: 187–258 K input tokens against 68 K, 6.5 s a generation
// against 5.0). 96 KiB holds nearly every page whole; a larger one rides by its head, and the model snapshots the
// element it needs by target.
export const OUTPUT_BYTES = 96 * 1024
const PREVIEW_BYTES = 4 * 1024
/** A linked text artifact past the reply's bound rides by its head this long, marked with what is left: a page's
 * snapshot begins with its banner, menus, filters and first rows, which is what the next decision needs (WebArena
 * 2026-09-16: every click on the 237 KB orders grid answered with a path alone, and the model spent a generation on
 * a whole-page snapshot that came back as a 4 KB preview). */
const ARTIFACT_HEAD_BYTES = 12 * 1024
/** The browser server's refusal of an element reference the page no longer has. The model answers it with a snapshot
 * and a second try (WebArena 2026-09-16: eight of the thirteen tool errors over 26 tasks); the reply carries the
 * page as it stands instead, so the second try is the next call. */
const STALE_REFERENCE = /Ref \S+ not found in the current page snapshot/
const replyText = (value: Json): string => isJsonObject(value) && Array.isArray(value["content"])
  ? value["content"].map(part => isJsonObject(part) && typeof part["text"] === "string" ? part["text"] : "").join("\n") : ""

/** The tools of a browser server that read the page without acting on it: their replies carry no page, and the page
 * stands as the last reply that carried one showed it. */
const READING_TOOLS: ReadonlySet<string> = new Set(["browser_snapshot", "browser_evaluate", "browser_find", "browser_console_messages", "browser_network_requests", "browser_take_screenshot"])

/** A page as a browser server's reply shows it: the URL and title under "### Page", and the snapshot text, inline in
 * its fence or in the file the reply links (its head, past the bound). Absent when the reply shows no page. */
type PageView = Readonly<{ url?: string; title?: string; snapshot?: string }>
const pageView = (text: string, artifactText: Readonly<Record<string, string>>, root: string): PageView | undefined => {
  if (!/^### (?:Page|Snapshot)$/m.test(text)) return undefined
  const url = /^- Page URL: (.+)$/m.exec(text)?.[1]?.trim()
  const title = /^- Page Title: (.+)$/m.exec(text)?.[1]?.trim()
  const inline = /^### Snapshot\n```yaml\n([\s\S]*?)\n```/m.exec(text)?.[1]
  const linked = /^### Snapshot\n- \[[^\]]*\]\(((?:\.{1,2}\/)?[^)\s:]+)\)/m.exec(text)?.[1]
  const snapshot = inline ?? (linked === undefined ? undefined : artifactText[resolve(root, linked)])
  return { ...(url === undefined ? {} : { url }), ...(title === undefined ? {} : { title }), ...(snapshot === undefined ? {} : { snapshot }) }
}

/** A snapshot line's shape: what it says with its reference taken out, since a server numbers references anew while
 * the page stands the same. */
const shapes = (snapshot: string): readonly string[] => snapshot.split("\n").map(line => line.replace(/ \[ref=[a-z0-9]+\]/g, "").trimEnd()).filter(line => line.trim() !== "")

/** The lines one reading has that the other has not, as a multiset: a row added by a filter is one line added. */
const linesAdded = (from: readonly string[], to: readonly string[]): readonly string[] => {
  const counts = new Map<string, number>()
  for (const line of from) counts.set(line, (counts.get(line) ?? 0) + 1)
  const added: string[] = []
  for (const line of to) {
    const held = counts.get(line) ?? 0
    if (held > 0) counts.set(line, held - 1)
    else added.push(line)
  }
  return added
}

/** The aria snapshot without what no decision reads: a bare wrapper, a line that holds nothing but a reference, gives
 * its place to its children, and the cursor hint on every link and button states no fact the role does not. A quarter
 * of a page's bytes on median (660 WebArena pages, 2026-09-16), every reference the model acts on kept: 3 of 234
 * targets in the traces named a bare wrapper, and the child in its place answers the same click. */
const BARE_WRAPPER = /^- generic \[ref=[a-z0-9]+\]:\s*$/
export const compactSnapshot = (snapshot: string): string => {
  const out: string[] = []
  const dropped: number[] = []
  for (const line of snapshot.split("\n")) {
    const indent = line.length - line.trimStart().length
    while (dropped.length > 0 && indent <= dropped[dropped.length - 1]!) dropped.pop()
    const body = line.slice(indent)
    if (BARE_WRAPPER.test(body)) { dropped.push(indent); continue }
    out.push(`${" ".repeat(Math.max(0, indent - 2 * dropped.length))}${body.replaceAll(" [cursor=pointer]", "")}`)
  }
  return out.join("\n")
}
/** A reply's text with its inline snapshot compacted; the linked file on disk stays whole. */
const compactReplyText = (text: string): string => text.replace(/^(### Snapshot\n```yaml\n)([\s\S]*?)(\n```)/m, (_match, open: string, body: string, close: string) => `${open}${compactSnapshot(body)}${close}`)
const compactReply = (value: Json): Json => {
  if (!isJsonObject(value) || !Array.isArray(value["content"])) return value
  return { ...value, content: value["content"].map(part => isJsonObject(part) && typeof part["text"] === "string" ? { ...part, text: compactReplyText(part["text"]) } : part) }
}

/** Framing stays bounded even when a peer never sends its terminating newline. */
export async function* lines(input: AsyncIterable<Uint8Array>, limit: number): AsyncGenerator<string> {
  let buffer = Buffer.alloc(0)
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk])
    let end: number
    while ((end = buffer.indexOf(10)) >= 0) {
      if (end > limit) throw new Error(`Line exceeds ${limit} bytes`)
      const line = buffer.subarray(0, end).toString("utf8")
      buffer = buffer.subarray(end + 1)
      if (line.trim() !== "") yield line
    }
    if (buffer.length > limit) throw new Error(`Line exceeds ${limit} bytes`)
  }
  if (buffer.length > 0) throw new Error("Input ended without a terminating newline")
}

/** The arguments a tool requires, each with its declared meaning: a call is spelled from the server that is running, not
 * from a remembered version of it (WebArena, 2026-09-15: 13 calls over 24 attempts named element references ref, a
 * selector or a snapshot line where the pinned Playwright MCP wants the snapshot's reference as target; a name alone
 * did not settle what target takes). */
export function requiredArguments(tool: Record<string, Json>): Readonly<Record<string, string>> {
  const schema = tool["inputSchema"]
  if (!isJsonObject(schema) || !Array.isArray(schema["required"])) return {}
  const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {}
  const out: Record<string, string> = {}
  for (const name of schema["required"]) {
    if (typeof name !== "string") continue
    const property = properties[name]
    out[name] = isJsonObject(property) && typeof property["description"] === "string" ? property["description"].slice(0, 160) : ""
  }
  return out
}

/** The absolute paths of the files a result links relatively, resolved against the server's working directory: the model
 * reads them there instead of hunting for them (WebArena, 2026-09-15: 13 find and ls lines over 24 attempts looked for a
 * snapshot or an evaluation result the reply had linked as ./name). */
const linkedArtifacts = (value: Json, root: string): readonly string[] => {
  const found = new Set<string>()
  if (isJsonObject(value) && Array.isArray(value["content"])) {
    for (const part of value["content"]) {
      if (!isJsonObject(part) || typeof part["text"] !== "string") continue
      for (const match of part["text"].matchAll(/\]\(((?:\.{1,2}\/)?[^)\s:]+)\)/g)) found.add(resolve(root, match[1]!))
    }
  }
  return [...found].slice(0, 16)
}

/** The text of the files a result links, read into the reply while the reply stays within its bound: a page snapshot the
 * server wrote beside its reply reaches the model in the generation that acted, not the next (WebArena 2026-09-15, run 6:
 * 29 of 200 generations read the snapshot file an action had just linked). Binary files and text past the bound stay
 * files the model reads by path. */
const TEXT_ARTIFACT = /\.(?:md|markdown|ya?ml|txt|json|csv|log|html?)$/i
/** A page snapshot the server wrote beside its reply, compacted on its way into the reply as an inline one is. */
const TEXT_SNAPSHOT = /page-[^/\\]*\.ya?ml$/i
const linkedText = async (artifacts: readonly string[], budget: number): Promise<Readonly<Record<string, string>>> => {
  const text: Record<string, string> = {}
  let remaining = budget
  for (const path of artifacts) {
    if (!TEXT_ARTIFACT.test(path)) continue
    let data: Buffer
    try { data = await readFile(path) } catch { continue }
    const compact = TEXT_SNAPSHOT.test(path)
    if (data.length <= remaining) {
      text[path] = compact ? compactSnapshot(data.toString("utf8")) : data.toString("utf8")
      remaining -= data.length
      continue
    }
    const head = Math.min(ARTIFACT_HEAD_BYTES, remaining)
    if (head <= 0) continue
    // The cut lands on a character boundary and at a line's end where one is near, never inside a multibyte sequence.
    let end = head
    while (end > 0 && (data[end]! & 0xc0) === 0x80) end--
    const line = data.subarray(0, end).lastIndexOf("\n")
    if (line > end / 2) end = line + 1
    const shown = data.subarray(0, end).toString("utf8")
    text[path] = `${compact ? compactSnapshot(shown) : shown}\n… [the head: ${end} of ${data.length} bytes; read the file by path for the rest]`
    remaining -= end
  }
  return text
}

/** One ordinary process owns one stdio MCP session. Machine knows neither. */
export class McpClient {
  readonly #child: ChildProcessWithoutNullStreams
  readonly #root: string
  #next = 0
  #failure: Error | undefined
  #pending: Readonly<{ id: number; resolve(value: Json): void; reject(error: Error): void }> | undefined
  #closed = false
  #directory: string | undefined
  #catalog: readonly Record<string, Json>[] | undefined
  /** The page as the last reply that showed one read it, and how many calls have read it since it last changed. */
  #page: Readonly<{ url?: string; title?: string; lines: readonly string[]; since: number; readings: number }> | undefined
  #calls = 0
  #finish: () => void = () => {}
  readonly #finished = new Promise<void>(resolve => { this.#finish = resolve })

  constructor(command: string, args: readonly string[], root: string) {
    this.#root = resolve(root)
    this.#child = spawn(command, [...args], { cwd: this.#root, stdio: ["pipe", "pipe", "pipe"] })
    this.#child.stderr.pipe(process.stderr)
    this.#child.once("error", error => this.#fail(error))
    this.#child.stdin.on("error", error => this.#fail(error))
    this.#child.once("exit", (code, signal) => this.#fail(new Error(`MCP server exited (${signal ?? code})`)))
    void this.#receive().catch(error => this.#fail(new Error(errorMessage(error))))
  }

  get ended(): boolean { return this.#closed || this.#failure !== undefined }
  get finished(): Promise<void> { return this.#finished }

  #fail(error: Error): void {
    this.#failure ??= error
    this.#pending?.reject(error)
    this.#pending = undefined
    this.#finish()
  }

  async #receive(): Promise<void> {
    for await (const line of lines(this.#child.stdout, WIRE_BYTES)) {
      const value: unknown = parseJson(line, { repair: false })
      if (!isJsonObject(value) || value["jsonrpc"] !== "2.0") throw new Error("Invalid MCP JSON-RPC message")
      if (typeof value["method"] === "string") {
        if (value["method"] === "notifications/tools/list_changed") this.#catalog = undefined
        if (value["id"] !== undefined) {
          const result = value["method"] === "roots/list"
            ? { roots: [{ uri: pathToFileURL(this.#root).href, name: "workspace" }] }
            : value["method"] === "ping" ? {} : undefined
          this.#write({ jsonrpc: "2.0", id: value["id"], ...(result === undefined ? { error: { code: -32601, message: "Client method is not supported" } } : { result }) })
        }
        continue
      }
      if (this.#pending === undefined || value["id"] !== this.#pending.id) continue
      const pending = this.#pending!
      this.#pending = undefined
      if (value["error"] !== undefined) pending.reject(new Error(`MCP error: ${JSON.stringify(value["error"])}`))
      else if (value["result"] !== undefined) pending.resolve(value["result"])
      else pending.reject(new Error("MCP reply has neither result nor error"))
    }
    this.#fail(new Error("MCP server closed stdout"))
  }

  #write(value: Json): void {
    if (this.ended) throw this.#failure ?? new Error("MCP session is closed")
    const line = `${JSON.stringify(value)}\n`
    if (Buffer.byteLength(line) > WIRE_BYTES) throw new Error("MCP request exceeds 16 MiB")
    this.#child.stdin.write(line)
  }

  async #request(method: string, params: Json, deadline: number): Promise<Json> {
    if (this.#pending !== undefined) throw new Error("MCP calls must execute serially")
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error("Request expired before dispatch")
    const id = ++this.#next
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<Json>((resolve, reject) => {
        this.#pending = { id, resolve, reject }
        timer = setTimeout(() => {
          this.#fail(new Error(`MCP ${method} timed out after dispatch; inspect the counterpart before retrying`))
        }, remaining)
        this.#write({ jsonrpc: "2.0", id, method, params })
      })
    } finally { clearTimeout(timer); this.#pending = undefined }
  }

  async start(): Promise<Json> {
    const deadline = Date.now() + 20_000
    const result = await this.#request("initialize", { protocolVersion: "2025-11-25", capabilities: { roots: { listChanged: false } }, clientInfo: { name: "berry-stdio-client", version: "1.0.0" } }, deadline)
    if (!isJsonObject(result) || !["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"].includes(String(result["protocolVersion"]))) throw new Error("Unsupported MCP protocol version")
    this.#write({ jsonrpc: "2.0", method: "notifications/initialized" })
    const tools = await this.#tools(deadline)
    const listed = tools.slice(0, 64)
    const required = listed.flatMap(tool => { const names = requiredArguments(tool); return Object.keys(names).length ? [[tool["name"]!, names]] : [] })
    return { ready: true, operational: false, tools: listed.map(tool => tool["name"]!), toolCount: tools.length, required: Object.fromEntries(required) }
  }

  async #tools(deadline: number): Promise<readonly Record<string, Json>[]> {
    if (this.#catalog !== undefined) return this.#catalog
    const tools: Record<string, Json>[] = []
    let cursor: string | undefined
    let bytes = 0
    for (let page = 0; page < 100; page += 1) {
      const result = await this.#request("tools/list", cursor === undefined ? {} : { cursor }, deadline)
      if (!isJsonObject(result) || !Array.isArray(result["tools"])) throw new Error("MCP tools/list returned no tools array")
      for (const tool of result["tools"]) {
        if (!isJsonObject(tool) || typeof tool["name"] !== "string") throw new Error("Invalid MCP tool declaration")
        bytes += Buffer.byteLength(JSON.stringify(tool))
        if (bytes > WIRE_BYTES) throw new Error("MCP catalog exceeds 16 MiB")
        tools.push(tool)
      }
      cursor = typeof result["nextCursor"] === "string" ? result["nextCursor"] : undefined
      if (cursor === undefined) { this.#catalog = tools; return tools }
    }
    throw new Error("MCP catalog exceeds 100 pages")
  }

  async #save(data: Uint8Array, extension: string): Promise<string> {
    if (this.#directory === undefined) {
      const root = join(this.#root, ".mcp")
      await mkdir(root, { recursive: true })
      this.#directory = await mkdtemp(join(root, "results-"))
    }
    const path = join(this.#directory, `${++this.#next}.${extension}`)
    await writeFile(path, data, { flag: "wx" })
    return path
  }

  async #project(value: Json): Promise<Readonly<{ path: string; cwd: string; bytes: number; result: Json; artifacts?: readonly string[]; artifactText?: Readonly<Record<string, string>> }>> {
    let result = value
    if (isJsonObject(value) && Array.isArray(value["content"])) {
      const content: Json[] = []
      for (const part of value["content"]) {
        if (isJsonObject(part) && ["image", "audio"].includes(String(part["type"])) && typeof part["data"] === "string" && typeof part["mimeType"] === "string") {
          const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "audio/wav": "wav", "audio/mpeg": "mp3" }
          const bytes = decodeBase64(part["data"])
          const path = await this.#save(bytes, extensions[part["mimeType"]] ?? "bin")
          const { data: _data, ...metadata } = part
          content.push({ ...metadata, path, bytes: bytes.length })
        } else content.push(part)
      }
      result = { ...value, content }
    }
    const bytes = Buffer.from(JSON.stringify(result))
    const path = await this.#save(bytes, "json")
    const artifacts = linkedArtifacts(value, this.#root)
    const artifactText = artifacts.length ? await linkedText(artifacts, OUTPUT_BYTES - Math.min(bytes.length, OUTPUT_BYTES)) : {}
    return { path, cwd: this.#root, bytes: bytes.length, ...(artifacts.length ? { artifacts } : {}), ...(Object.keys(artifactText).length ? { artifactText } : {}), result: bytes.length <= OUTPUT_BYTES ? result
      : { note: "Preview only; read the complete JSON at the reply's path before using its contents", preview: bytes.subarray(0, PREVIEW_BYTES).toString("utf8") } }
  }

  async execute(line: string): Promise<Json> {
    let id: Json = null
    let dispatched = false
    try {
      const input: unknown = parseJson(line, { repair: false })
      if (!isJsonObject(input)) throw new Error("Send {id,tool,args}, {id,describe}, or {id} to list tools")
      const candidate = input["id"]
      if (!(typeof candidate === "string" && candidate.length > 0 && candidate.length <= 128) && !(typeof candidate === "number" && Number.isSafeInteger(candidate))) throw new Error("id must be a short nonempty string or safe integer")
      id = candidate!
      if (this.ended) throw this.#failure ?? new Error("MCP session is closed")
      if (Object.keys(input).some(key => !["id", "tool", "args", "describe", "cursor", "timeoutMs", "catalog"].includes(key))) throw new Error("Allowed fields: id, tool, args, describe, cursor, timeoutMs, catalog")
      const timeout = input["timeoutMs"] ?? 50_000
      if (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300_000) throw new Error("timeoutMs must be an integer in 1..300000")
      const tool = input["tool"], describe = input["describe"]
      if (tool !== undefined && describe !== undefined) throw new Error("tool and describe are mutually exclusive")
      if (input["args"] !== undefined && (tool === undefined || !isJsonObject(input["args"]))) throw new Error("args must be an object and requires tool")
      const cursor = input["cursor"] ?? 0
      if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < 0 || ((tool !== undefined || describe !== undefined) && input["cursor"] !== undefined)) throw new Error("cursor is a nonnegative integer for catalog listing only")
      const deadline = Date.now() + timeout
      const tools = await this.#tools(deadline)
      // The whole catalog as declared, for the machine that binds the server's tools; the model reads the paged listing.
      if (input["catalog"] === true) return { id, ok: true, result: { tools: tools.map(item => ({ name: item["name"]!, description: item["description"] ?? null, inputSchema: item["inputSchema"] ?? null, ...(item["annotations"] === undefined ? {} : { annotations: item["annotations"] }) })) } }
      if (tool === undefined && describe === undefined) {
        const page: Json[] = []
        for (const item of tools.slice(cursor)) {
          const required = requiredArguments(item)
          const compact = { name: item["name"]!, description: String(item["description"] ?? "").slice(0, 200), ...(Object.keys(required).length ? { required } : {}) }
          if (Buffer.byteLength(JSON.stringify(page)) + Buffer.byteLength(JSON.stringify(compact)) > 6000) break
          page.push(compact)
        }
        return { id, ok: true, result: { tools: page, ...(cursor + page.length < tools.length ? { nextCursor: cursor + page.length } : {}) } }
      }
      const name = tool ?? describe
      if (typeof name !== "string") throw new Error("Unknown MCP tool; list the catalog before calling it")
      if (!tools.some(item => item["name"] === name)) throw new Error("Unknown MCP tool; list the catalog before calling it")
      if (describe !== undefined) return { id, ok: true, ...await this.#project(tools.find(item => item["name"] === name)!) }
      if (Date.now() >= deadline) throw new Error("Request expired before dispatch")
      dispatched = true
      const result = await this.#request("tools/call", { name, arguments: input["args"] ?? {} }, deadline)
      const failed = isJsonObject(result) && result["isError"] === true
      // The reply the model reads: its page compacted; the server's own file beside it stays whole.
      const shown = compactReply(result)
      const projected = await this.#project(shown)
      const page = failed ? undefined : this.#observePage(name, pageView(replyText(shown), projected.artifactText ?? {}, this.#root))
      if (failed && name !== "browser_snapshot" && STALE_REFERENCE.test(replyText(result)) && tools.some(item => item["name"] === "browser_snapshot") && Date.now() < deadline) {
        try {
          const text = replyText(await this.#request("tools/call", { name: "browser_snapshot", arguments: {} }, deadline))
          if (text !== "") return { id, ok: false, ...projected, note: "The reference named no element of the page as it stands; pageNow is the page's snapshot now, with live references.",
            pageNow: Buffer.byteLength(text) > OUTPUT_BYTES ? `${compactReplyText(text.slice(0, OUTPUT_BYTES))}\n… [the head of the page's snapshot; browser_snapshot reads the rest]` : compactReplyText(text) }
        } catch { /* The refusal stands alone. */ }
      }
      return { id, ok: !failed, ...projected, ...(page === undefined ? {} : { page }) }
    } catch (error) {
      return { id, ok: false, error: errorMessage(error), ...(dispatched ? { indeterminate: true } : {}) }
    }
  }

  /** What a reply's page is against the last one shown: the same page, or what changed, so the generation that acted
   * reads the change in the receipt instead of asking for the page again (WebArena 2026-09-16: 31 snapshots asked
   * right after an action whose reply carried the page); and how many calls have read the page since it last changed,
   * so a loop over an unchanging page is a fact the model reads, not a feeling (task 185: 49 generations, seven
   * readings of one empty list in a row). */
  #observePage(tool: string, view: PageView | undefined): Json | undefined {
    this.#calls += 1
    const readings = (): Readonly<Record<string, Json>> => this.#page === undefined || this.#page.readings < 2 ? {}
      : { readings: `${this.#page.readings} calls have read this page since it last showed a change, at call ${this.#page.since}` }
    if (view?.snapshot === undefined) {
      if (this.#page === undefined || !READING_TOOLS.has(tool)) return undefined
      this.#page = { ...this.#page, readings: this.#page.readings + 1 }
      const noted = readings()
      return Object.keys(noted).length === 0 ? undefined : noted
    }
    const lines = shapes(view.snapshot)
    const before = this.#page
    const named = { ...(view.url === undefined ? {} : { url: view.url }), ...(view.title === undefined ? {} : { title: view.title }) }
    if (before !== undefined && before.url === view.url && before.lines.length === lines.length && before.lines.every((line, at) => line === lines[at])) {
      this.#page = { ...before, readings: before.readings + 1 }
      return { ...named, change: "unchanged: the page reads as the last reply showed it", ...readings() }
    }
    const added = before === undefined ? [] : linesAdded(before.lines, lines)
    const removed = before === undefined ? 0 : linesAdded(lines, before.lines).length
    this.#page = { ...named, lines, since: this.#calls, readings: 0 }
    return {
      ...named,
      change: before === undefined ? "the first page shown" : before.url !== view.url ? "a new page" : `the same URL, ${added.length} line${added.length === 1 ? "" : "s"} added, ${removed} removed`,
      ...(added.length === 0 ? {} : { added: added.slice(0, 8).map(line => line.trim().slice(0, 160)) }),
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#fail(new Error("MCP session closed"))
    this.#child.stdin.end()
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { this.#child.kill("SIGKILL"); resolve() }, 1000)
      this.#child.once("exit", () => { clearTimeout(timer); resolve() })
      this.#child.kill("SIGTERM")
    })
  }
}

const run = async (): Promise<void> => {
  const [command, ...args] = process.argv.slice(2)
  if (command === undefined) throw new Error("Usage: node client.ts <MCP server executable> [args...]")
  const client = new McpClient(command, args, process.cwd())
  const close = async (code: number): Promise<void> => { await client.close(); process.exit(code) }
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void close(0) })
  try {
    process.stdout.write(`${JSON.stringify(await client.start())}\n`)
    const read = async (): Promise<void> => {
      for await (const line of lines(process.stdin, INPUT_BYTES)) {
        process.stdout.write(`${JSON.stringify(await client.execute(line))}\n`)
        if (client.ended) break
      }
    }
    // Idle server death cannot leave a seemingly live process waiting for input.
    await Promise.race([read(), client.finished.then(async () => { await new Promise(resolve => setImmediate(resolve)) })])
    await close(client.ended ? 1 : 0)
  } catch (error) { process.stderr.write(`${errorMessage(error)}\n`); await close(1) }
}

if (import.meta.main) await run()
