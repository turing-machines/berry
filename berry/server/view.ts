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
 */
export const PAGE_FAULT_CAP = 8

export const PRELUDE =
  `<script>(()=>{let left=${PAGE_FAULT_CAP};const post=(fault)=>{if(left-->0)try{parent.postMessage({fault},"*")}catch{}};` +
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
