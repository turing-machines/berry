import type { IncomingMessage, ServerResponse } from "node:http"
import { Address } from "../memory/address.ts"
import { Tree } from "../memory/tree.ts"
import type { World } from "../world/port.ts"
import { fault, headers } from "./answer.ts"
import { EXECUTABLE_WALL, executableType, HOST_TOKEN_PREFIX, mediaEssence } from "./wire.ts"

/**
 * THE VIEW DOOR'S PROJECTION over a page's bytes: the report prelude and
 * the appearance ear, injected after the doctype so standards mode
 * holds. The stored bytes are never touched — this is the door's
 * projection, not the blob. The prelude closes the white-page class: a
 * page that dies only in a user's console teaches its author nothing,
 * so script errors, failed resources, unhandled rejections and wall
 * violations post one {fault} husk each to the hosting frame,
 * storm-capped per page load. The ear accepts only the host's
 * appearance: token names and values are gated, so a foreign message
 * can never plant arbitrary style.
 *
 * THE PAGE'S REACH: a page reaches the web, and on its own origin only
 * `/view/` (its own labels) and `/route/` (a process API) — the origin
 * gate refuses every other door of the machine to the opaque frame. A
 * refused door is the quiet death the prelude also reports: a page that
 * asks `/api/…` of the machine, expecting the server that once served it,
 * would otherwise poll a 403 forever with nothing in the record. So every
 * programmatic request (fetch, XHR, EventSource, WebSocket) is read at
 * its call and a door outside the reach posts one `page_door` fault per
 * path — the report, never a second wall: the request still goes, and
 * the gate is the one refusal.
 */
const PAGE_FAULT_CAP = 8

export const PRELUDE =
  `<script>(()=>{let left=${PAGE_FAULT_CAP};const post=(fault)=>{if(left-->0)try{parent.postMessage({fault},"*")}catch{}};` +
  'const doors=new Set();const reach=(u)=>{let x;try{x=new URL(String(u),location.href)}catch{return}if(x.host!==location.host)return;const p=x.pathname;if(p.startsWith("/route/")||p.startsWith("/view/")||doors.has(p))return;doors.add(p);post({code:"page_door",detail:{path:p}})};' +
  'const g=globalThis;const f=g.fetch;if(typeof f==="function")g.fetch=function(i){reach(i&&typeof i==="object"&&"url"in i?i.url:i);return f.apply(this,arguments)};' +
  'const X=g.XMLHttpRequest;if(X&&X.prototype&&typeof X.prototype.open==="function"){const o=X.prototype.open;X.prototype.open=function(m,u){reach(u);return o.apply(this,arguments)}}' +
  'for(const n of ["EventSource","WebSocket"]){const C=g[n];if(typeof C!=="function")continue;const W=function(u){reach(u);return new C(...arguments)};W.prototype=C.prototype;Object.setPrototypeOf(W,C);g[n]=W}' +
  'addEventListener("error",(e)=>{if(e&&typeof e.message==="string"&&e.message!==""){post({code:"page_error",detail:{message:String(e.message),source:String(e.filename||""),line:e.lineno||0}})}else{const t=e&&e.target;const s=t&&(t.src||t.href);if(s)post({code:"page_resource",detail:{source:String(s)}})}},true);' +
  'addEventListener("unhandledrejection",(e)=>post({code:"page_rejection",detail:{message:String((e&&e.reason&&(e.reason.message||e.reason))||"")}}));' +
  'addEventListener("securitypolicyviolation",(e)=>post({code:"page_wall",detail:{blocked:String((e&&e.blockedURI)||""),directive:String((e&&e.violatedDirective)||"")}}));' +
  'addEventListener("message",(e)=>{const h=e&&e.data&&e.data.host;if(!h||typeof h!=="object")return;const r=document.documentElement;if(!r)return;' +
  'if(h.theme==="light"||h.theme==="dark")r.setAttribute("data-host-theme",h.theme);const t=h.tokens;' +
  `if(t&&typeof t==="object")for(const k in t){if(/^[a-z][a-z-]*$/.test(k)&&typeof t[k]==="string"&&t[k].length<64)r.style.setProperty("${HOST_TOKEN_PREFIX}"+k,t[k])}})})()</script>`

const DOCTYPE = /^\s*<!doctype[^>]*>/i

export const injectPrelude = (html: string): string => {
  const match = DOCTYPE.exec(html)
  if (match === null) return `${PRELUDE}${html}`
  const at = match.index + match[0].length
  return `${html.slice(0, at)}${PRELUDE}${html.slice(at)}`
}

/** THE VIEW DOOR: the executable face of a standing graph value — a
 * `text/html` Payload runs as a page (the prelude injected, the wall
 * pinned), a Tree with an `index.html` is a site whose relative assets
 * resolve along its own labels. A projection of immutable bytes: the
 * door writes nothing, and a content address caches forever. History
 * still does not execute — reaching this door is the eye's deliberate
 * presentation, never the feed's reading. */
export const serveView = (world: World, response: ServerResponse, url: URL): void => {
  const [spelled = "", ...rawLabels] = url.pathname.slice("/view/".length).split("/")
  const labels = rawLabels.map((label) => decodeURIComponent(label)).filter((label) => label !== "")
  const address = Address.of(decodeURIComponent(spelled))
  if (address === undefined) {
    fault(response, 404, "view_unknown", "the view door serves /view/<address>[/<path>]")
    return
  }
  const block = world.read(address)
  if (block === undefined) {
    fault(response, 404, "view_unknown")
    return
  }
  if (block.body.kind === "bytes") {
    if (labels.length > 0) {
      fault(response, 404, "view_unknown", "a payload has no inner path")
      return
    }
    face(world, response, address)
    return
  }
  if (Tree.of(block) !== undefined) {
    if (labels.length === 0) {
      response.writeHead(302, headers({ location: `/view/${address.value}/index.html` }))
      response.end()
      return
    }
    let target: Address | undefined
    try {
      target = Tree.at(world.memory, address, labels)
    } catch {
      target = undefined
    }
    const held = target === undefined ? undefined : world.read(target)
    if (held?.body.kind === "bytes") {
      face(world, response, held.address)
      return
    }
    if (Tree.of(held) !== undefined) {
      response.writeHead(302, headers({ location: `${url.pathname}/index.html` }))
      response.end()
      return
    }
    fault(response, 404, "view_unknown", "no such path in the tree")
    return
  }
  fault(response, 404, "view_unknown", "the view door serves a Payload or a Tree site")
}

/** One face of one immutable Payload: html carries the prelude, every
 * executable type wears the one wall, and nothing is ever sniffed. */
const face = (world: World, response: ServerResponse, descriptor: Address): void => {
  const payload = world.payload(descriptor)
  const pinned = {
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
  }
  const bare = mediaEssence(payload.mediaType)
  if (bare === "text/html") {
    const bytes = new TextEncoder().encode(injectPrelude(payload.text()))
    response.writeHead(200, headers({ ...pinned, "content-type": payload.mediaType, "content-length": String(bytes.length) }))
    response.end(bytes)
    return
  }
  response.writeHead(200, headers({ ...pinned, "content-type": payload.mediaType, "content-length": String(payload.size) }))
  for (const chunk of payload.chunks()) response.write(chunk)
  response.end()
}

/** THE PAYLOAD DOOR (GET /blob?descriptor=): the raw bytes of one
 * immutable Payload, whole or by range, under the same pins as a face —
 * immutable cache, no sniffing, the wall on executable types. */
export const servePayload = async (world: World, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
  let payload
  try {
    payload = world.payload(Address.parse(url.searchParams.get("descriptor") ?? ""))
  } catch {
    fault(response, 404, "blob_unknown")
    return
  }
  const asked = byteRange(request.headers.range, payload.size)
  if (asked === "unsatisfiable") {
    response.writeHead(416, headers({ "content-range": `bytes */${payload.size}` }))
    response.end()
    return
  }
  const range = asked ?? { start: 0, end: payload.size }
  // Executable bytes execute on an opaque origin at every door that
  // serves them (EXECUTABLE_WALL); every payload answer refuses type
  // sniffing, so a declared media type is the only authority.
  response.writeHead(asked === undefined ? 200 : 206, headers({
    "content-type": payload.mediaType,
    "content-length": String(range.end - range.start),
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
    ...(asked === undefined ? {} : { "content-range": `bytes ${range.start}-${range.end - 1}/${payload.size}` }),
  }))
  let offset = 0
  for (const chunk of payload.chunks()) {
    const from = Math.max(range.start - offset, 0)
    const to = Math.min(range.end - offset, chunk.length)
    if (from < to && !response.write(chunk.subarray(from, to))) await new Promise<void>((resolve) => response.once("drain", resolve))
    offset += chunk.length
    if (offset >= range.end) break
  }
  response.end()
}

type ByteRange = Readonly<{ start: number; end: number }>

const byteRange = (header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "")
  if (match === null) return undefined
  const from = match[1] ?? ""
  const to = match[2] ?? ""
  let start = 0
  let end = size
  if (from === "" && to !== "") start = Math.max(0, size - Number(to))
  else {
    start = Number(from === "" ? 0 : from)
    end = to === "" ? size : Math.min(size, Number(to) + 1)
  }
  return !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start >= end ? "unsatisfiable" : { start, end }
}
