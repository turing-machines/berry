import { Header, Pax } from "tar"
import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import { mediaType } from "../utils/media.ts"
import { externalHttpUrl } from "../utils/url.cjs"
import type { WireScreen } from "./wire.ts"
import type { ExecutionTrace } from "../processor/processor.ts"
import { decodeContent, type Content } from "../processor/record.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import { escapeHtml } from "../utils/html.ts"
import { framedScrollbarCss } from "../utils/html.ts"

type Reader = Readonly<{ read(address: Address): Block | undefined }>

// Installed before author scripts and styles, including when the document has no head. The scrollbar
// follows the host's grip token so a framed screen scrolls like the Glass around it; author styles win.
const PRELUDE = `<style>${framedScrollbarCss("var(--host-grip,rgba(128,128,128,.5))")}</style><script>(()=>{
let left=8;
const fault=(code,message)=>{if(left-->0)parent.postMessage({fault:{code,message:String(message).slice(0,2000)}},"*")};
addEventListener("error",e=>fault("page_error",e.message||e.target?.src||e.target?.href||"Resource failed"),true);
addEventListener("unhandledrejection",e=>fault("page_rejection",e.reason?.message||e.reason));
addEventListener("securitypolicyviolation",e=>fault("page_policy",e.violatedDirective));
addEventListener("message",e=>{
if(e.source!==parent||!e.data?.host)return;
const {theme,tokens}=e.data.host,r=document.documentElement;
if(theme==="light"||theme==="dark")r.setAttribute("data-host-theme",theme);
if(tokens&&typeof tokens==="object")for(const [key,value] of Object.entries(tokens))
if(/^[a-z][a-z-]*$/.test(key)&&typeof value==="string"&&value.length<64)r.style.setProperty("--host-"+key,value);
});
})()</script>`

const pageProjection = (page: string): Uint8Array => {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(page)?.[0] ?? ""
  return encodeUtf8(`${doctype || "<!doctype html>"}${PRELUDE}${page.slice(doctype.length)}`)
}

const SITE_TYPES: Readonly<Record<string, string>> = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", wasm: "application/wasm", mp4: "video/mp4", mp3: "audio/mpeg", pdf: "application/pdf", txt: "text/plain" }

/** One owner validates the descriptor and chooses its presentation. Reads only. */
export class Screens {
  readonly #reader: Reader

  constructor(reader: Reader) { this.#reader = reader }

  /** Existing screen descriptors explicitly referenced by returned content.
   * Structure is validated by resolve(), independently of a model rewriting a link. */
  referenced(content: Content): readonly WireScreen[] {
    const candidates = new Map<string, Address>()
    for (const part of content) {
      if (part.kind === "text") {
        for (const match of part.text.matchAll(/sha256:([0-9a-f]{64})(?![0-9a-z_])/g)) candidates.set(match[1]!, Address.parse(match[1]!))
      } else if (part.mediaType === "application/json") {
        for (const edge of this.#block(part.address).edges) candidates.set(edge.toString(), edge)
      }
    }
    return [...candidates.values()].flatMap(address => {
      try { return [this.resolve(address)] } catch { return [] }
    })
  }

  list(trace: ExecutionTrace): readonly Readonly<{ address: string; title: string }>[] {
    const events = new Map(trace.events.map(entry => [entry.address.toString(), entry.event]))
    const screens = new Map<string, Readonly<{ address: string; title: string }>>()
    let head: string | undefined = trace.registers.head.toString()
    while (head !== undefined) {
      const event = events.get(head)
      if (event === undefined) break
      if (event.kind === "input" && event.source === "machine" && event.origin?.via === RETURN_VIA) {
        for (const screen of this.referenced(event.content)) if (!screens.has(screen.title)) screens.set(screen.title, { address: screen.address, title: screen.title })
      }
      // What the line publishes: the model's words, a return's, and the words of a session's ending the host delivered,
      // a machine value whose text names the pages the session made (a task's site is Berry's page as much as the
      // chat's own; the chat never repeats the link).
      const parts = event.kind === "output" ? event.items : event.kind === "return" ? decodeContent(this.#block(event.value)) : event.kind === "input" && event.origin?.via === RETURN_VIA ? event.content : []
      for (const part of parts) if (part.kind === "text") for (const match of part.text.matchAll(/screen:sha256:([0-9a-f]{64})(?![0-9a-z_])/g)) {
        const address = match[1]!
        let title: string
        try { title = this.resolve(Address.parse(address)).title } catch {
          // A bad publication remains inspectable without hiding other screens.
          title = `Invalid screen ${address.slice(0, 12)}`
        }
        if (!screens.has(title)) screens.set(title, { address, title })
      }
      head = "predecessor" in event ? event.predecessor.toString() : undefined
    }
    return [...screens.values()]
  }

  resolve(address: Address): WireScreen {
    const block = this.#block(address)
    if (block.data().length > 16_384) throw new Error("screen descriptor exceeds 16384 bytes")
    const value = decodeJson(block.data())
    if (!isJsonObject(value) || typeof value["title"] !== "string" || value["title"].trim() === "" || value["title"].length > 200) throw new Error("screen requires a title of 1 to 200 characters")
    const base = { address: address.toString(), title: value["title"] }
    if (Object.keys(value).length === 2 && typeof value["url"] === "string") {
      const url = externalHttpUrl(value["url"])
      if (url === undefined || new URL(url).username !== "" || new URL(url).password !== "") throw new Error("screen url must be HTTP(S) without credentials")
      return { ...base, kind: "app", url }
    }
    if (Object.keys(value).length !== 3 || typeof value["content"] !== "string" || !/^sha256:[0-9a-f]{64}$/.test(value["content"]) || typeof value["mediaType"] !== "string") throw new Error("screen requires title, content reference and mediaType, or title and url")
    const content = Address.parse(value["content"].slice(7))
    if (!block.edges.some(edge => edge.equals(content))) throw new Error("screen content must be a descriptor edge")
    const bytes = this.#block(content).data()
    const type = mediaType(value["mediaType"])
    const kind = type === "application/vnd.berry.directory" ? "site" : type === "text/html" ? "page"
      : type.startsWith("text/") || type === "application/json" ? "text"
      : /^(image|audio|video)\//.test(type) || type === "application/pdf" ? "media" : "download"
    if (kind === "page") {
      let structured = false
      try { decodeJson(bytes); structured = true } catch { /* HTML is not canonical JSON. */ }
      if (structured) throw new Error("HTML screen content points to JSON instead of an HTML document. Publish the HTML file address returned by read_file or the file field of write_file; a command receipt is a separate value.")
    }
    return { ...base, kind, content: content.toString(), mediaType: type }
  }

  data(screen: WireScreen): Uint8Array {
    if (screen.kind === "app") throw new Error("a live application has no stored source")
    return this.#block(Address.parse(screen.content)).data()
  }

  frame(screen: WireScreen): Uint8Array {
    if (screen.kind !== "page") throw new Error("screen is not an HTML page")
    return pageProjection(decodeUtf8(this.data(screen)))
  }

  asset(screen: WireScreen, path: readonly string[]): Readonly<{ data: Uint8Array; mediaType: string }> {
    if (screen.kind === "page" && (path.filter(Boolean).length === 0 || path.join("/") === "index.html")) return { data: this.frame(screen), mediaType: "text/html" }
    if (screen.kind !== "site") throw new Error("screen is not a directory application")
    if (path.length > 64 || path.some(name => name === "." || name === ".." || /[\\/\0]/.test(name))) throw new Error("invalid application path")
    let block = this.#block(Address.parse(screen.content))
    let directory = true
    const entries = () => {
      if (!directory || block.data().length > 4 * 1024 * 1024) throw new Error("invalid application directory")
      return this.#entries(block)
    }
    let name = "index.html"
    for (const segment of path.filter(Boolean)) {
      const entry = entries().find(entry => entry.name === segment)
      if (entry === undefined) throw new Error(`application asset is absent: ${segment}`)
      block = this.#block(entry.address)
      directory = entry.kind === "directory"
      name = entry.name
    }
    if (directory) {
      const children = entries()
      const index = children.find(entry => entry.name === "index.html" && entry.kind === "file")
      if (index === undefined) return { mediaType: "text/html", data: encodeUtf8(`<!doctype html><title>${escapeHtml(screen.title)}</title><h1>${escapeHtml(screen.title)}</h1><ul>${children.map(entry => `<li><a href="${encodeURIComponent(entry.name)}${entry.kind === "directory" ? "/" : ""}">${escapeHtml(entry.name)}</a></li>`).join("")}</ul>`) }
      block = this.#block(index.address)
      name = index.name
    }
    const type = SITE_TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream"
    return { data: type === "text/html" ? pageProjection(decodeUtf8(block.data())) : block.data(), mediaType: type }
  }

  /** A directory download contains the original graph files, never the internal manifest or frame prelude. */
  archive(screen: WireScreen): Uint8Array {
    if (screen.kind !== "site") throw new Error("screen is not a directory")
    const chunks: Buffer[] = []
    let bytes = 1024, files = 0
    const add = (directory: Block, prefix: string, depth: number): void => {
      if (depth > 64) throw new Error("directory nesting exceeds download limit")
      for (const entry of this.#entries(directory)) {
        const path = prefix + entry.name
        const block = this.#block(entry.address)
        if (++files > 4096) throw new Error("directory exceeds download entry limit")
        const data = entry.kind === "file" ? block.data() : new Uint8Array()
        const header = new Header({ path, size: data.length, type: entry.kind === "file" ? "File" : "Directory", mode: entry.kind === "file" ? 0o644 : 0o755, mtime: new Date(0) })
        const pax = header.encode() ? new Pax({ path }).encode() : Buffer.alloc(0)
        const padding = Buffer.alloc((512 - data.length % 512) % 512)
        bytes += pax.length + 512 + data.length + padding.length
        if (bytes > 64 * 1024 * 1024) throw new Error("directory exceeds 64 MiB download limit")
        chunks.push(pax, header.block!, Buffer.from(data), padding)
        if (entry.kind === "directory") add(block, path + "/", depth + 1)
      }
    }
    add(this.#block(Address.parse(screen.content)), "", 0)
    chunks.push(Buffer.alloc(1024))
    return Buffer.concat(chunks)
  }

  #entries(block: Block): readonly Readonly<{ name: string; kind: "file" | "directory"; address: Address }>[] {
    if (block.data().length > 4 * 1024 * 1024) throw new Error("invalid application directory")
    const value = decodeJson(block.data())
    if (!isJsonObject(value) || !Array.isArray(value["entries"])) throw new Error("application content must be an imported directory")
    return value["entries"].map(entry => {
      if (!isJsonObject(entry) || typeof entry["name"] !== "string" || /[:\\/\0]/.test(entry["name"]) || entry["name"] === "" || entry["name"] === "." || entry["name"] === ".." || !Number.isSafeInteger(entry["edge"]) || (entry["kind"] !== "file" && entry["kind"] !== "directory")) throw new Error("invalid application directory entry")
      const address = block.edges[Number(entry["edge"])]
      if (address === undefined) throw new Error("application directory edge is absent")
      return { name: entry["name"], kind: entry["kind"], address }
    })
  }

  #block(address: Address): Block {
    const block = this.#reader.read(address)
    if (block === undefined) throw new Error(`screen block is absent: ${address}`)
    return block
  }
}
