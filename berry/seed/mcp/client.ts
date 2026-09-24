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
/** The pictures one reply carries to the machine at most, beside the reply and outside its bound. */
const MEDIA_CARRIED_BYTES = 4 * 1024 * 1024
/** A linked text artifact past the reply's bound rides by its head this long, marked with what is left: a page's
 * snapshot begins with its banner, menus, filters and first rows, which is what the next decision needs (WebArena
 * 2026-09-16: every click on the 237 KB orders grid answered with a path alone, and the model spent a generation on
 * a whole-page snapshot that came back as a 4 KB preview). */
const ARTIFACT_HEAD_BYTES = 12 * 1024
/** The browser server's refusal of an element reference the page no longer has. The model answers it with a snapshot
 * and a second try (WebArena 2026-09-16: eight of the thirteen tool errors over 26 tasks); the reply carries the
 * page as it stands instead, so the second try is the next call. */
const replyText = (value: Json): string => isJsonObject(value) && Array.isArray(value["content"])
  ? value["content"].map(part => isJsonObject(part) && typeof part["text"] === "string" ? part["text"] : "").join("\n") : ""

/** The tools of a browser server that read the page without acting on it: their replies carry no page, and the page
 * stands as the last reply that carried one showed it. */
const READING_TOOLS: ReadonlySet<string> = new Set(["browser_snapshot", "browser_evaluate", "browser_find", "browser_console_messages", "browser_network_requests", "browser_take_screenshot"])
/** The acts whose reply the server sends without the page: the client reads the page after them and names what changed. */
const PAGELESS_ACTS: ReadonlySet<string> = new Set(["browser_type", "browser_fill_form"])

/** Many pages, one function, one call: the client's own tool over a browser server's navigate and evaluate, offered
 * beside the server's tools whenever both stand. The model's prior reads pages one per generation, two generations
 * each (WebArena 2026-09-16: 30 such pairs over 42 traces, 40 generations beyond the first); the list is the same
 * prior at one call. Within the machine's bound on one call the pages that are not reached are named, and a second
 * call takes them. */
export const READ_PAGES = "browser_read_pages"
const READ_PAGES_LIMIT = 50
/** The seconds one page costs at least: a navigation and an evaluation, with the settle after each; the last page is
 * not begun when less than this remains, so the return to the starting page still fits. */
const PAGE_BUDGET_MS = 4_000
const READ_PAGES_TOOL: Readonly<Record<string, Json>> = {
  name: READ_PAGES,
  description: `Read many pages with one function in one call: navigate to each url in turn, run the function there as browser_evaluate would, and return every value together, then come back to the page this call started on (return:false stays on the last page). Use it whenever the same reading is wanted from several pages: one call instead of one navigation and one evaluation per page. Up to ${READ_PAGES_LIMIT} urls; pages the call's time did not reach are listed under unreached, and a second call takes them.`,
  inputSchema: { type: "object", required: ["urls", "function"], additionalProperties: false, properties: {
    urls: { type: "array", minItems: 1, maxItems: READ_PAGES_LIMIT, items: { type: "string" }, description: "the pages to read, in order" },
    function: { type: "string", description: "the JavaScript function to run on each page, as browser_evaluate takes it: () => { … } returning a JSON value" },
    return: { type: "boolean", description: "come back to the page this call started on (default true)" },
  } },
}
/** A target spelled in the snapshot's own notation (ref=e12, [ref=e12]) names the reference inside it: the notation
 * is stripped wherever a target stands in the arguments, and the reply says so (WebArena 246, 2026-09-16: two calls
 * refused for "ref=f1e116"). */
const TARGET_NOTATION = /^\[?ref=([A-Za-z0-9]+)\]?$/
const plainTargets = (value: Json, notes: string[]): Json => {
  if (Array.isArray(value)) return value.map(item => plainTargets(item, notes))
  if (!isJsonObject(value)) return value
  const out: Record<string, Json> = {}
  for (const [key, item] of Object.entries(value)) {
    const match = key === "target" && typeof item === "string" ? TARGET_NOTATION.exec(item) : null
    if (match && match[1] !== undefined && match[1] !== item) { notes.push(`target ${item} read as ${match[1]}`); out[key] = match[1] }
    else out[key] = plainTargets(item, notes)
  }
  return out
}
/** The same arguments with one reference respelled wherever it stands, in a top-level target or a form's fields. */
const respelled = (value: Json, from: string, to: string): Json => {
  if (Array.isArray(value)) return value.map(item => respelled(item, from, to))
  if (!isJsonObject(value)) return value
  const out: Record<string, Json> = {}
  for (const [key, item] of Object.entries(value)) out[key] = key === "target" && item === from ? to : respelled(item, from, to)
  return out
}
const STALE_REF = /Ref (\S+) not found in the current page snapshot/
/** A browser server's refusal whose call log says the act was performed and only the wait after it ran out
 * (Playwright: "click action done" then "waiting for scheduled navigations to finish", 5 s; a forum's submit,
 * WebArena reddit 2026-09-17: six of nine traces spent a generation on a snapshot after it): the act stands. */
const ACT_DONE_TIMEOUT = /Timeout \d+ms exceeded[\s\S]*- [\w ]+ action done/

/** The value a browser server's evaluate reply carries, as JSON when it parses and as text otherwise. */
const evaluatedValue = (text: string): Json => {
  const at = text.indexOf("### Result\n")
  const rest = at < 0 ? text : text.slice(at + "### Result\n".length)
  const end = rest.indexOf("\n### ")
  const raw = (end < 0 ? rest : rest.slice(0, end)).trim()
  try { return parseJson(raw, { repair: false }) as Json } catch { return raw }
}
const finalUrl = (text: string): string | undefined => /^- Page URL: (.+)$/m.exec(text)?.[1]?.trim()

/** The road under which the machine serves its own pages to the browser this server drives: the drive endpoint the
 * machine hands the server (`<door>/browser/<drive token>/drive`, world/browser.ts) names the door and the token, and
 * the machine's server reads `<door>/browser/<drive token>/own/<path>` as the path itself, relayed or not. Absent for
 * a server that drives no browser of the machine's. */
const DRIVE_ENDPOINT = /(?:^|=)(wss?):\/\/(\S+\/browser\/[^/?#\s]+)\/drive$/
const ownRoad = (args: readonly string[]): string | undefined => {
  for (const arg of args) {
    const match = DRIVE_ENDPOINT.exec(arg)
    if (match !== null) return `${match[1] === "wss" ? "https" : "http"}://${match[2]}/own`
  }
  return undefined
}

/** The page's own ways out, read once per origin: every link of its navigation, hidden ones included, with the path of
 * its menu, so the next page is named by its address instead of guessed or reached by two clicks (WebArena
 * 2026-09-16: a menu's links are hidden until it opens and never in the snapshot; the model guessed a section's
 * address, or clicked the menu and then the item, about one generation a task). */
const LINKS_LIMIT = 300
const LINKS_FUNCTION = `() => {
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim();
  const seen = new Map();
  for (const a of document.querySelectorAll('nav a[href], [role=navigation] a[href], header a[href], [role=menubar] a[href], [role=menu] a[href]')) {
    const href = a.href;
    if (!href || !href.startsWith(location.origin) || /#$/.test(href) || href === location.href) continue;
    const own = label(a);
    if (!own) continue;
    const path = [];
    let el = a.parentElement;
    while (el && path.length < 4) {
      if (el.tagName === 'LI') { const head = el.querySelector(':scope > a, :scope > span, :scope > strong, :scope > div > a'); const text = head && head !== a ? label(head) : ''; if (text && text !== own) path.unshift(text); }
      el = el.parentElement;
    }
    if (!seen.has(href)) seen.set(href, [...path, own].join(' › '));
  }
  return [...seen].slice(0, ${LINKS_LIMIT}).map(([href, text]) => ({ text, href }));
}`
const originOf = (url: string | undefined): string | undefined => { try { return url === undefined ? undefined : new URL(url).origin } catch { return undefined } }

/** A page as a browser server's reply shows it: the URL and title under "### Page", and the snapshot text, inline in
 * its fence or in the file the reply links (its head, past the bound). Absent when the reply shows no page. */
type PageView = Readonly<{ url?: string; title?: string; snapshot?: string }>
const pageView = (text: string, artifactText: Readonly<Record<string, string>>, root: string): PageView | undefined => {
  if (!/^### (?:Page|Snapshot)$/m.test(text)) return undefined
  const url = finalUrl(text)
  const title = /^- Page Title: (.+)$/m.exec(text)?.[1]?.trim()
  const inline = /^### Snapshot\n```yaml\n([\s\S]*?)\n```/m.exec(text)?.[1]
  const linked = /^### Snapshot\n- \[[^\]]*\]\(((?:\.{1,2}\/)?[^)\s:]+)\)/m.exec(text)?.[1]
  const snapshot = inline ?? (linked === undefined ? undefined : artifactText[resolve(root, linked)])
  return { ...(url === undefined ? {} : { url }), ...(title === undefined ? {} : { title }), ...(snapshot === undefined ? {} : { snapshot }) }
}

/** A snapshot line's shape: what it says with its reference taken out, since a server numbers references anew while
 * the page stands the same; the line itself rides beside it, so what is shown keeps the reference the model acts on. */
type Shaped = Readonly<{ shape: string; line: string }>
const shapes = (snapshot: string): readonly Shaped[] => snapshot.split("\n").filter(line => line.trim() !== "").map(line => ({ shape: line.replace(/ \[ref=[a-z0-9]+\]/g, "").replace(" [active]", "").trim(), line: line.trimEnd() }))

/** The lines one reading has that the other has not, as a multiset by shape: a row added by a filter is one line added. */
const linesAdded = (from: readonly Shaped[], to: readonly Shaped[]): readonly Shaped[] => {
  const counts = new Map<string, number>()
  for (const { shape } of from) counts.set(shape, (counts.get(shape) ?? 0) + 1)
  const added: Shaped[] = []
  for (const held of to) {
    const count = counts.get(held.shape) ?? 0
    if (count > 0) counts.set(held.shape, count - 1)
    else added.push(held)
  }
  return added
}

/** The frame of a page whole, its long data by the head and the count: a table's body keeps its first rows and a
 * list its first items, and one line says how many more there are and how to read them. The model reads a grid's
 * rows by its own script and narrows it with the page's own filter, and what it needs from the snapshot is the frame,
 * the filters and the count (WebArena 2026-09-16: grids of 160–270 KB rode by a 12 KB head that ended in the menu,
 * two clicks then named references of a page gone, and one asked for the whole page again; folded, the same grids
 * are 8–11 KB and ride whole). Recursive: a table inside a row folds by the same law. */
const KEPT_ROWS = 5
const KEPT_ITEMS = 8
const ROW_CONTAINERS = new Set(["rowgroup"])
const ITEM_CONTAINERS = new Set(["list", "listbox", "menu", "tree", "tablist", "radiogroup"])
const ITEM_ROLES = new Set(["listitem", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "tab", "radio"])
const roleOf = (body: string): string | undefined => /^- ([a-z]+)\b/.exec(body)?.[1]
const indentOf = (line: string): number => line.length - line.trimStart().length
export const foldSnapshot = (snapshot: string): string => {
  const lines = snapshot.split("\n")
  const out: string[] = []
  // A subtree ends before the next line at the container's indentation or less; blank lines belong to nobody.
  const subtreeEnd = (start: number, indent: number): number => {
    let end = start + 1
    while (end < lines.length && (lines[end]!.trim() === "" || indentOf(lines[end]!) > indent)) end += 1
    return end
  }
  const fold = (from: number, to: number): void => {
    let at = from
    while (at < to) {
      const line = lines[at]!
      const indent = indentOf(line)
      const body = line.slice(indent)
      const role = roleOf(body)
      if (role !== undefined && (ROW_CONTAINERS.has(role) || ITEM_CONTAINERS.has(role)) && body.endsWith(":")) {
        const end = subtreeEnd(at, indent)
        const children: number[] = []
        for (let i = at + 1; i < end; i += 1) if (indentOf(lines[i]!) === indent + 2 && lines[i]!.slice(indent + 2).startsWith("- ")) children.push(i)
        const rows = ROW_CONTAINERS.has(role)
        const members = children.filter(i => { const r = roleOf(lines[i]!.slice(indent + 2)); return rows ? r === "row" : r !== undefined && ITEM_ROLES.has(r) })
        const header = rows && members.length > 0 && lines.slice(members[0]!, members.length > 1 ? members[1] : end).some(held => /^\s*- columnheader\b/.test(held))
        const kept = rows ? KEPT_ROWS : KEPT_ITEMS
        if (!header && members.length > (rows ? kept : kept * 3)) {
          const cut = members[kept]!
          out.push(line)
          fold(at + 1, cut)
          const unit = rows ? "row" : "item"
          out.push(`${" ".repeat(indent + 2)}- … ${members.length - kept} more ${unit}s not shown; all ${members.length} stand in this page's DOM: read them there with browser_evaluate${rows ? ", or narrow the table with the page's own filter" : ""}`)
          at = end
          continue
        }
        out.push(line)
        fold(at + 1, end)
        at = end
        continue
      }
      out.push(line)
      at += 1
    }
  }
  fold(0, lines.length)
  return out.join("\n")
}

/** The aria snapshot without what no decision reads: a bare wrapper, a line that holds nothing but a reference, gives
 * its place to its children, and the cursor hint on every link and button states no fact the role does not. A quarter
 * of a page's bytes on median (660 WebArena pages, 2026-09-16), every reference the model acts on kept: 3 of 234
 * targets in the traces named a bare wrapper, and the child in its place answers the same click. */
const BARE_WRAPPER = /^- generic \[ref=[a-z0-9]+\]:\s*$/
const compactSnapshot = (snapshot: string): string => {
  const out: string[] = []
  const dropped: number[] = []
  for (const line of snapshot.split("\n")) {
    const indent = line.length - line.trimStart().length
    while (dropped.length > 0 && indent <= dropped[dropped.length - 1]!) dropped.pop()
    const body = line.slice(indent)
    if (BARE_WRAPPER.test(body)) { dropped.push(indent); continue }
    out.push(`${" ".repeat(Math.max(0, indent - 2 * dropped.length))}${body.replaceAll(" [cursor=pointer]", "")}`)
  }
  return foldSnapshot(out.join("\n"))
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
function requiredArguments(tool: Record<string, Json>): Readonly<Record<string, string>> {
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
    let read: Buffer
    try { read = await readFile(path) } catch { continue }
    // A page snapshot is compacted and folded whole before the bound is asked: a grid of 230 KB folds to 9 KB and
    // rides whole; the head is the road for what stays large after that.
    const data = TEXT_SNAPSHOT.test(path) ? Buffer.from(compactSnapshot(read.toString("utf8")), "utf8") : read
    if (data.length <= remaining) {
      text[path] = data.toString("utf8")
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
    text[path] = `${data.subarray(0, end).toString("utf8")}\n… [the head: ${end} of ${data.length} bytes; read the file by path for the rest]`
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
  #page: Readonly<{ url?: string; title?: string; lines: readonly Shaped[]; since: number; readings: number }> | undefined
  #calls = 0
  /** The origins whose links were read once already. */
  readonly #origins = new Set<string>()
  /** Where the machine serves its own pages to the browser this server drives (ownRoad). */
  readonly #own: string | undefined
  #finish: () => void = () => {}
  readonly #finished = new Promise<void>(resolve => { this.#finish = resolve })

  constructor(command: string, args: readonly string[], root: string) {
    this.#root = resolve(root)
    this.#own = ownRoad(args)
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
    const tools = await this.#offered(deadline)
    const listed = tools.slice(0, 64)
    const required = listed.flatMap(tool => { const names = requiredArguments(tool); return Object.keys(names).length ? [[tool["name"]!, names]] : [] })
    return { ready: true, operational: false, tools: listed.map(tool => tool["name"]!), toolCount: tools.length, required: Object.fromEntries(required) }
  }

  /** The catalog as offered: the server's tools, and the client's own page reader where the server can navigate and
   * evaluate. A server that drives the machine's browser offers no close of its own: the machine's session owns the
   * page's lifetime (its host refuses Page.close), so the server's browser_close only let go of its own automation, the
   * page stood and its tools answered no more; the next opens were new sessions until the limit refused them (dev
   * 2026-09-20 21:26: browser_close twice, a refusal "session limit reached", browser list, two closes). browser
   * {action:"close"} is the one close. */
  async #offered(deadline: number): Promise<readonly Record<string, Json>[]> {
    const declared = await this.#tools(deadline)
    const tools = this.#own === undefined ? declared : declared.filter(tool => tool["name"] !== "browser_close")
    const names = new Set(tools.map(tool => tool["name"]))
    return names.has("browser_navigate") && names.has("browser_evaluate") && !names.has(READ_PAGES) ? [...tools, READ_PAGES_TOOL] : tools
  }

  /** A page address as the browser tool admits it (world/browser.ts): a path of the machine's own, or a file URL into
   * the workspace read as that path, is the page at the machine's own road; any other address stands as it is. One
   * admission for every gesture (dev 2026-09-20..23: browser_navigate answered ok:false on every own path that
   * browser open had accepted, and tasks reloaded through evaluate, reopened, or typed the relay's own URL by hand,
   * eight generations in one chain). */
  #address(url: string, notes: string[]): string {
    const path = url.startsWith("file:///workspace/") ? url.slice("file://".length) : url
    if (!/^\/(?!\/)/.test(path)) return url
    if (this.#own === undefined) throw new Error(`url ${url} is a path of this machine, and this server drives no browser of the machine's: open the page with browser {action:"open",url:"${path}"}`)
    notes.push(`url ${url} read as this machine's own page${path === url ? "" : ` ${path}`}`)
    return `${this.#own}${path}`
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

  async #project(value: Json): Promise<Readonly<{ path: string; cwd: string; bytes: number; result: Json; artifacts?: readonly string[]; artifactText?: Readonly<Record<string, string>>; media?: readonly Json[] }>> {
    let result = value
    const media: Json[] = []
    let carried = 0
    if (isJsonObject(value) && Array.isArray(value["content"])) {
      const content: Json[] = []
      for (const part of value["content"]) {
        if (isJsonObject(part) && ["image", "audio"].includes(String(part["type"])) && typeof part["data"] === "string" && typeof part["mimeType"] === "string") {
          const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "audio/wav": "wav", "audio/mpeg": "mp3" }
          const bytes = decodeBase64(part["data"])
          const path = await this.#save(bytes, extensions[part["mimeType"]] ?? "bin")
          const { data: _data, ...metadata } = part
          content.push({ ...metadata, path, bytes: bytes.length })
          // A picture rides to the machine beside the reply, outside the reply's bound: the machine stores it and the
          // receipt shows it, so a screenshot is never followed by a read of its own file (phone 2026-09-20..23: every
          // browser_take_screenshot of 30 was followed by read_file of the PNG it named).
          if (part["type"] === "image" && (carried += bytes.length) <= MEDIA_CARRIED_BYTES) media.push({ path, mimeType: part["mimeType"], data: part["data"] })
        } else content.push(part)
      }
      result = { ...value, content }
    }
    const bytes = Buffer.from(JSON.stringify(result))
    const path = await this.#save(bytes, "json")
    const artifacts = linkedArtifacts(value, this.#root)
    const artifactText = artifacts.length ? await linkedText(artifacts, OUTPUT_BYTES - Math.min(bytes.length, OUTPUT_BYTES)) : {}
    return { path, cwd: this.#root, bytes: bytes.length, ...(artifacts.length ? { artifacts } : {}), ...(Object.keys(artifactText).length ? { artifactText } : {}), ...(media.length ? { media } : {}), result: bytes.length <= OUTPUT_BYTES ? result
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
      const tools = await this.#offered(deadline)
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
      const found = typeof name === "string" ? tools.find(item => item["name"] === name) : undefined
      if (typeof name !== "string" || found === undefined) throw new Error("Unknown MCP tool; list the catalog before calling it")
      if (describe !== undefined) return { id, ok: true, ...await this.#project(found) }
      const notes: string[] = []
      const plain = plainTargets(input["args"] ?? {}, notes)
      const args = name === "browser_navigate" && isJsonObject(plain) && typeof plain["url"] === "string" ? { ...plain, url: this.#address(plain["url"], notes) } : plain
      if (Date.now() >= deadline) throw new Error("Request expired before dispatch")
      dispatched = true
      if (name === READ_PAGES) return { id, ...await this.#readPages(input["args"] ?? {}, deadline) }
      const result = await this.#request("tools/call", { name, arguments: args }, deadline)
      const failed = isJsonObject(result) && result["isError"] === true
      // The reply the model reads: its page compacted; the server's own file beside it stays whole.
      let shown = compactReply(result)
      let projected = await this.#project(shown)
      let view = pageView(replyText(shown), projected.artifactText ?? {}, this.#root)
      // An act the server answers without the page: the client reads the page itself and names what the act changed.
      if (!failed && view?.snapshot === undefined && PAGELESS_ACTS.has(name) && tools.some(item => item["name"] === "browser_snapshot") && Date.now() < deadline) {
        try { view = pageView(compactReplyText(replyText(await this.#request("tools/call", { name: "browser_snapshot", arguments: {} }, deadline))), {}, this.#root) }
        catch { /* The act's reply stands alone. */ }
      }
      // An act the server performed whose wait after it ran out: the act stands, so the reply is the page after it,
      // as any act's reply is, and the server's timed-out wait is the note; a reply that led with the server's error
      // text and carried the page beside it still cost the generation that read the page again (paired round,
      // 2026-09-17: five of eight traces).
      const performed = failed && !READING_TOOLS.has(name) && ACT_DONE_TIMEOUT.test(replyText(result)) && tools.some(item => item["name"] === "browser_snapshot") && Date.now() < deadline
      if (performed) {
        try {
          const after = compactReply(await this.#request("tools/call", { name: "browser_snapshot", arguments: {} }, deadline))
          const projectedAfter = await this.#project(after)
          const wait = /Timeout (\d+)ms exceeded/.exec(replyText(result))?.[1]
          shown = after
          projected = projectedAfter
          view = pageView(replyText(after), projectedAfter.artifactText ?? {}, this.#root)
          notes.push(`the act was performed and this reply is the page after it; the server's wait for what follows the act ran out${wait === undefined ? "" : ` after ${wait} ms`}`)
        } catch { /* The refusal stands alone. */ }
      }
      const page = failed && !performed ? undefined : this.#observePage(name, view)
      const links = failed && !performed ? undefined : await this.#links(view, tools, deadline)
      if (failed && name !== "browser_snapshot" && STALE_REF.test(replyText(result)) && tools.some(item => item["name"] === "browser_snapshot") && Date.now() < deadline) {
        try {
          const text = replyText(await this.#request("tools/call", { name: "browser_snapshot", arguments: {} }, deadline))
          // A reference spelled without its frame's prefix, or with the prefix's letter wrong, names the one element
          // the page numbers so (the model writes e65 where the page reads f1e65, WebArena 2026-09-16: four calls over
          // thirty traces; e9e108 for f9e108, 2026-09-17): the call is made again with the page's own spelling
          // wherever the reference stands in its arguments, and the reply says so.
          const target = STALE_REF.exec(replyText(result))?.[1]
          const spelling = target === undefined || /^f\d+e\d+$/.test(target) ? undefined : /^(?:[a-z](\d+))?e(\d+)$/.exec(target) ?? undefined
          const renumbered = spelling === undefined ? [] : [...new Set([...text.matchAll(/\[ref=(f(\d+)e(\d+))\]/g)].filter(match => match[3] === spelling[2] && (spelling[1] === undefined || match[2] === spelling[1])).map(match => match[1]!))]
          const spelled = renumbered[0]
          if (renumbered.length === 1 && spelled !== undefined && Date.now() < deadline) {
            const again = await this.#request("tools/call", { name, arguments: respelled(args, target!, spelled) }, deadline)
            const failedAgain = isJsonObject(again) && again["isError"] === true
            if (!failedAgain) {
              const shownAgain = compactReply(again)
              const projectedAgain = await this.#project(shownAgain)
              const pageAgain = this.#observePage(name, pageView(replyText(shownAgain), projectedAgain.artifactText ?? {}, this.#root))
              return { id, ok: true, ...projectedAgain, note: [...notes, `target ${target} named no element; the page numbers it ${spelled}, and the call was made with that`].join("; "), ...(pageAgain === undefined ? {} : { page: pageAgain }) }
            }
          }
          if (text !== "") return { id, ok: false, ...projected, note: "The reference named no element of the page as it stands; pageNow is the page's snapshot now, with live references.",
            pageNow: Buffer.byteLength(text) > OUTPUT_BYTES ? `${compactReplyText(text.slice(0, OUTPUT_BYTES))}\n… [the head of the page's snapshot; browser_snapshot reads the rest]` : compactReplyText(text) }
        } catch { /* The refusal stands alone. */ }
      }
      return { id, ok: !failed || performed, ...projected, ...(notes.length === 0 ? {} : { note: notes.join("; ") }), ...(page === undefined ? {} : { page }), ...(links === undefined ? {} : { links }) }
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
    if (before !== undefined && before.url === view.url && before.lines.length === lines.length && before.lines.every((held, at) => held.shape === lines[at]!.shape)) {
      this.#page = { ...before, readings: before.readings + 1 }
      return { ...named, change: "unchanged: the page reads as the last reply showed it", ...readings() }
    }
    const added = before === undefined ? [] : linesAdded(before.lines, lines)
    const removed = before === undefined ? 0 : linesAdded(lines, before.lines).length
    this.#page = { ...named, lines, since: this.#calls, readings: 0 }
    return {
      ...named,
      change: before === undefined ? "the first page shown" : before.url !== view.url ? "a new page" : `the same URL, ${added.length} line${added.length === 1 ? "" : "s"} added, ${removed} removed`,
      // The lines as they stand, references included: what is shown is what the model acts on.
      ...(added.length === 0 ? {} : { added: added.slice(0, 8).map(({ line }) => line.trim().slice(0, 200)) }),
    }
  }

  /** The links of a page's navigation, once per origin, read by the client's own evaluation; absent after the first
   * page of an origin, and absent where the page has none. */
  async #links(view: PageView | undefined, tools: readonly Record<string, Json>[], deadline: number): Promise<Json | undefined> {
    const origin = originOf(view?.url)
    if (origin === undefined || this.#origins.has(origin) || !tools.some(item => item["name"] === "browser_evaluate") || Date.now() >= deadline) return undefined
    this.#origins.add(origin)
    try {
      const value = evaluatedValue(replyText(await this.#request("tools/call", { name: "browser_evaluate", arguments: { function: LINKS_FUNCTION } }, deadline)))
      return Array.isArray(value) && value.length > 0 ? value.slice(0, LINKS_LIMIT) : undefined
    } catch { return undefined }
  }

  /** Many pages, one function: each page in turn, its value or its error, the pages the time did not reach, and the
   * way back to the page the call began on. */
  async #readPages(args: Json, deadline: number): Promise<Readonly<Record<string, Json>>> {
    if (!isJsonObject(args) || !Array.isArray(args["urls"]) || args["urls"].length === 0 || args["urls"].length > READ_PAGES_LIMIT || args["urls"].some(url => typeof url !== "string") || typeof args["function"] !== "string") {
      return { ok: false, error: `${READ_PAGES} takes urls, a list of 1 to ${READ_PAGES_LIMIT} strings, and function, the JavaScript function to run on each page` }
    }
    const urls = args["urls"] as readonly string[]
    const back = args["return"] !== false
    const origin = this.#page?.url
    const pages: Json[] = []
    const unreached: string[] = []
    let lastView: PageView | undefined
    let lastUrl: string | undefined
    for (const url of urls) {
      if (deadline - Date.now() < PAGE_BUDGET_MS * (back && origin !== undefined ? 2 : 1)) { unreached.push(url); continue }
      try {
        const navigated = await this.#request("tools/call", { name: "browser_navigate", arguments: { url: this.#address(url, []) } }, deadline)
        const text = replyText(navigated)
        lastUrl = finalUrl(text) ?? url
        lastView = pageView(compactReplyText(text), {}, this.#root)
        if (isJsonObject(navigated) && navigated["isError"] === true) { pages.push({ url, error: text.slice(0, 400) }); continue }
        const evaluated = await this.#request("tools/call", { name: "browser_evaluate", arguments: { function: args["function"] } }, deadline)
        const reply = replyText(evaluated)
        if (isJsonObject(evaluated) && evaluated["isError"] === true) pages.push({ url, ...(lastUrl === url ? {} : { finalUrl: lastUrl }), error: reply.slice(0, 400) })
        else pages.push({ url, ...(lastUrl === url ? {} : { finalUrl: lastUrl }), value: evaluatedValue(reply) })
      } catch (error) { pages.push({ url, error: errorMessage(error) }); if (this.ended) break }
    }
    let returnedTo: string | undefined
    if (back && origin !== undefined && origin !== lastUrl && !this.ended && Date.now() < deadline) {
      try {
        const text = replyText(await this.#request("tools/call", { name: "browser_navigate", arguments: { url: origin } }, deadline))
        returnedTo = finalUrl(text) ?? origin
        lastView = pageView(compactReplyText(text), {}, this.#root)
      } catch { /* The last page read stands. */ }
    }
    const page = this.#observePage("browser_navigate", lastView)
    const result = { content: [{ type: "text", text: JSON.stringify({ pages, ...(unreached.length === 0 ? {} : { unreached }), ...(returnedTo === undefined ? {} : { returnedTo }) }, null, 1) }] }
    const projected = await this.#project(result)
    return { ok: true, ...projected, ...(page === undefined ? {} : { page }) }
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
