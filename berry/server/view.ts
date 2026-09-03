import { HOST_TOKEN_PREFIX } from "./wire.ts"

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
