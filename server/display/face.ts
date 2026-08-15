import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { BlockId } from "../../core/codec.ts"
import type { Block } from "../../core/block.ts"
import { HOST_TOKEN_PREFIX, PAGE_SANDBOX_GRANTS } from "../wire.ts"

/**
 * The DOCUMENT and RECORD faces (§12.2) — the frame door's presentation
 * component, carved beside the transport: the prelude a shown page
 * wears, the html shell a document face wears, and the readers that
 * turn a block into either. Transport (server/http.ts) consumes these;
 * nothing here touches a store — a face is a projection, never the
 * bytes, and never a landing.
 */

/** §12.2: the report prelude — a page's deaths return to the author.
 * Script errors, unhandled rejections, any policy refusal and failed
 * resource loads post `{fault}` to the hosting frame, which wraps the
 * `{page, fault}` act; a cap bounds the storm. Without this, a page
 * dies in the user's console: a live model rewrote one white page
 * byte-for-byte because nothing told it what had failed.
 *
 * The prelude also carries the appearance ear (§12.2): a HostAppearance
 * message from the hosting surface lands as `--host-*` custom
 * properties and a `data-host-theme` attribute on the page's root —
 * the page opts in by referencing them; nothing is restyled unasked.
 * Names are gated to lowercase-kebab and values to short strings, so a
 * foreign message can never plant arbitrary style. */
const REPORT_PRELUDE =
  '<script>(()=>{let left=8;const post=(fault)=>{if(left-->0)try{parent.postMessage({fault},"*")}catch{}};' +
  'addEventListener("error",(e)=>{if(e&&typeof e.message==="string"&&e.message!==""){post({code:"page_error",detail:{message:String(e.message),source:String(e.filename||""),line:e.lineno||0}})}else{const t=e&&e.target;const s=t&&(t.src||t.href);if(s)post({code:"page_resource",detail:{source:String(s)}})}},true);' +
  'addEventListener("unhandledrejection",(e)=>post({code:"page_rejection",detail:{message:String((e&&e.reason&&(e.reason.message||e.reason))||"")}}));' +
  'addEventListener("securitypolicyviolation",(e)=>post({code:"page_wall",detail:{blocked:String((e&&e.blockedURI)||""),directive:String((e&&e.violatedDirective)||"")}}));' +
  'addEventListener("message",(e)=>{const h=e&&e.data&&e.data.host;if(!h||typeof h!=="object")return;const r=document.documentElement;if(!r)return;' +
  'if(h.theme==="light"||h.theme==="dark")r.setAttribute("data-host-theme",h.theme);const t=h.tokens;' +
  `if(t&&typeof t==="object")for(const k in t){if(/^[a-z][a-z-]*$/.test(k)&&typeof t[k]==="string"&&t[k].length<64)r.style.setProperty("${HOST_TOKEN_PREFIX}"+k,t[k])}})})()</script>`

/** The prelude lands after the doctype so standards mode holds; a page
 * without one takes it first. The bytes themselves are never touched —
 * this is the frame door's projection, not the blob. */
export const injectPrelude = (page: string): string => {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(page)
  if (doctype === null) return `${REPORT_PRELUDE}${page}`
  const end = doctype.index + doctype[0].length
  return `${page.slice(0, end)}${REPORT_PRELUDE}${page.slice(end)}`
}

/** §12.7: model-authored executable bytes execute on an OPAQUE origin
 * at EVERY door that serves them — the CSP `sandbox` directive without
 * `allow-same-origin` strips the document's origin whatever tab or
 * frame hosts it, so a model-written page can never call the machine's
 * doors as the trusted glass (a wall with one unguarded door is a
 * detour, not a wall). Ordinary web reach stays — no connect-src
 * fence; containment lives at the Computer and network boundary, one
 * law for programs and pages — and no-cors subresources of the
 * machine (images, media via /bytes src) keep working, because a
 * subresource load is not a document origin. */
export const EXECUTABLE_WALL = `sandbox ${PAGE_SANDBOX_GRANTS}`

/** §12.7: the types whose bytes EXECUTE when navigated — the wall's
 * whole trigger; everything else serves verbatim without one. */
export const executableType = (mediaType: string): boolean => {
  const bare = (mediaType.split(";")[0] ?? "").trim().toLowerCase()
  return bare === "text/html" || bare === "application/xhtml+xml" || bare === "image/svg+xml"
}

/** The frame door's interpolations into html it mints itself. */
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string)

export const messageParts = (payload: JsonValue): readonly JsonValue[] =>
  isJsonObject(payload) && Array.isArray(payload["parts"]) ? payload["parts"] : []

/** §12.2 the immediate road's reading: a message's joined words. */
export const wordsOf = (payload: JsonValue): string =>
  messageParts(payload)
    .flatMap((part) => (isJsonObject(part) && part["kind"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")

/** Words ARE the page when they read as an html document — one
 * wrapping markdown fence unwrapped (a model often fences what it
 * stores); anything else reads as nothing and takes the document face. */
export const htmlDocumentOf = (text: string): string | undefined => {
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n?\s*```\s*$/.exec(text)
  const words = (fenced?.[1] ?? text).trim()
  const head = words.slice(0, 16).toLowerCase()
  return head.startsWith("<!doctype") || head.startsWith("<html") ? words : undefined
}

/** §12.2: the one shell every DOCUMENT face wears — readable type, the
 * glass's appearance honored through the prelude's `--host-*` ear with
 * standalone fallbacks per sky; a face is a projection, never the bytes. */
// The face palette restates the glass's own values (clients/packages/ui/palette.ts)
// — the wall keeps this layer app-free, and the markdown-twins witness
// pins each hex, so the document face and the glass cannot drift apart:
// they once disagreed on all four tokens in both themes.
const FACE_STYLE =
  ":root{--bg:#ffffff;--ink:#1c1f26;--muted:#8a8f99;--line:#e3e7ee;--panel:#f7f8fa;--accent:#1d6ef2}" +
  "@media (prefers-color-scheme:dark){:root{--bg:#1b2029;--ink:#e7ebf2;--muted:#828b99;--line:#2d3542;--panel:#151920;--accent:#d8dee8}}" +
  "body{margin:0;background:var(--host-background,var(--bg));color:var(--host-ink,var(--ink));font:15px/1.6 system-ui,sans-serif}" +
  "main{max-width:760px;margin:0 auto;padding:24px 20px}h1,h2,h3,h4,h5,h6{line-height:1.3}" +
  "pre{background:var(--host-panel,var(--panel));border:1px solid var(--host-border,var(--line));border-radius:6px;padding:12px;overflow-x:auto}" +
  "code{font:13px/1.5 ui-monospace,monospace}p code,li code,td code{background:var(--host-panel,var(--panel));padding:1px 4px;border-radius:4px}" +
  "blockquote{margin:0;padding:0 0 0 12px;border-left:3px solid var(--host-border,var(--line));color:var(--host-ink-muted,var(--muted))}" +
  "table{border-collapse:collapse}th,td{border:1px solid var(--host-border,var(--line));padding:4px 10px;text-align:left}" +
  "img,video{max-width:100%;border-radius:6px}audio{width:100%;max-width:480px}hr{border:0;border-top:1px solid var(--host-border,var(--line))}a{color:var(--host-accent,var(--accent))}" +
  ".meta{color:var(--host-ink-muted,var(--muted));font-size:13px}"

export const documentFace = (title: string, body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${escapeHtml(title)}</title><style>${FACE_STYLE}</style></head><body><main>${body}</main></body></html>`

export const shortId = (id: BlockId): string => `${(id as string).slice(0, 19)}…`

/** §3.7: the name the bytes wore at their door — presentation only. */
export const provenanceName = (block: Block): string | undefined => {
  const data = block.provenance.data
  return isJsonObject(data) && typeof data["name"] === "string" && data["name"] !== "" ? data["name"] : undefined
}

/** §12.2: the face of last resort — any block shows as its own record. */
export const recordFace = (block: Block): string =>
  documentFace(
    `${block.type} ${shortId(block.id)}`,
    `<p class="meta">${escapeHtml(block.type)} · ${escapeHtml(block.provenance.kind)}</p>` +
      `<pre>${escapeHtml(JSON.stringify(block.payload, null, 1) ?? "")}</pre>`,
  )
