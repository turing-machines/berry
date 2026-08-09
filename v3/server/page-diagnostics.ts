/**
 * WHAT A LIVE PAGE MAY LOAD, AND HOW ITS FAILURES REACH THE ONE WHO CAN
 * MEND THEM.
 *
 * A page is written by a model that never sees it run. Everything that
 * happens inside the frame — a script that 404s, a policy that blocks a
 * library, a reference error on line one — happens where only a person with
 * DevTools open can see it. A live tape paid the whole price: the model
 * shipped a 3D game, got "black screen" back, and spent ten passes guessing
 * — importing the library as a blob, rewriting its exports with a regular
 * expression, inlining 670 KB into the document — while the browser knew
 * the answer from the first second and told nobody.
 *
 * So the door hands every page a PRELUDE: a few lines that turn what the
 * browser knows into what the model reads. It teaches the page nothing and
 * asks it for nothing; a page written without it runs identically.
 *
 * AND WHAT THE BROWSER HIDES, THE PRELUDE NAMES. Errors the browser deems
 * foreign are MUTED — message gone, line 0 — and in a frame whose origin
 * is opaque that covers ES modules and every cross-origin file. A live
 * tape relayed the husk as if it were the fault: the model read
 * "Uncaught , line 0", confabulated a cause, and rewrote the wrong thing
 * while the real error waited underneath. A husk is not a fault; the
 * fault states that the text is hidden, where it can be seen, and the two
 * gestures that unhide it.
 *
 * THE POLICY, and why `'self'` was a trap. Screens are hosted in a
 * sandboxed frame with no `allow-same-origin`, so the document's origin is
 * OPAQUE — and against an opaque origin `'self'` matches nothing at all. A
 * policy written with it blocked the package's own sibling files: a page
 * could not load the module standing next to it, only inline script ever
 * ran, and the model kept concluding that one giant self-contained file was
 * the only shape that worked. The origin is therefore named EXPLICITLY.
 *
 * And the network is open. It was closed on the reasoning that a screen
 * needs nothing out there because its files are in the graph — true for a
 * card, false for an application: real ones load libraries, fonts, tiles,
 * models and data. The trade is stated plainly: a page that can call out
 * can carry out whatever it holds, and it holds what its author put in it.
 */

const PRELUDE = [
  "<script>(function(){",
  // Bounded: a page in a render loop can fault every frame, and a hundred
  // identical reports would be the model's whole next window.
  "var left=8;",
  "var say=function(code,detail){if(left--<=0)return;try{parent.postMessage({fault:{code:code,detail:detail}},'*')}catch(e){}};",
  // A failed subresource does not reach window.onerror as a message — it
  // arrives as an error EVENT on the element, in the capture phase only.
  // This is the one that names a blocked library by its URL.
  "window.addEventListener('error',function(e){",
  "var t=e.target;",
  "if(t&&t!==window&&(t.src||t.href)){say('page_resource_failed',{url:String(t.src||t.href),element:String(t.tagName||'').toLowerCase()});return}",
  // The browser MUTES an error it deems foreign — and in a sandboxed page
  // every script is foreign to the opaque origin, ES modules first of all.
  // The husk ("Script error.", "Uncaught ", line 0) relayed as if it were
  // the fault sent a live tape's model rewriting the wrong thing: the
  // fault must say what is hidden and how to see it, not pretend to be it.
  "var m=String(e.message||(e.error&&e.error.message)||'');",
  "if(m===''||/^(Script error\\.?|Uncaught)\\s*$/.test(m)){say('page_error',{muted:true,message:'the browser muted this error: in this sandboxed page (opaque origin) an ES module or a cross-origin script reports no text here. The error is real; only devtools shows its text. To read it yourself, use a classic inline <script> (not type=module), or try/catch in your own code and report what you catch.',source:String(e.filename||''),line:Number(e.lineno||0)});return}",
  "say('page_error',{message:m,source:String(e.filename||''),line:Number(e.lineno||0)})",
  "},true);",
  "window.addEventListener('unhandledrejection',function(e){var r=e.reason;say('page_rejected',{reason:String((r&&r.message)||r||'')})});",
  // A content policy refusal is invisible everywhere else: no error, no
  // status, just a resource that never arrives.
  "document.addEventListener('securitypolicyviolation',function(e){say('page_blocked',{blocked:String(e.blockedURI||''),directive:String(e.violatedDirective||'')})});",
  "})()</script>",
].join("")

/**
 * The prelude, placed where it cannot change how the document is parsed:
 * after the head opens, or after the html element, or after the doctype. A
 * script standing before the doctype puts the browser in quirks mode, and a
 * diagnostic that changes the layout it is diagnosing is worse than none.
 */
export const withDiagnostics = (html: string): string => {
  const at = (pattern: RegExp): number | undefined => {
    const match = pattern.exec(html)
    return match === null ? undefined : match.index + match[0].length
  }
  const cut = at(/<head[^>]*>/i) ?? at(/<html[^>]*>/i) ?? at(/<!doctype[^>]*>/i)
  return cut === undefined ? `${PRELUDE}${html}` : `${html.slice(0, cut)}${PRELUDE}${html.slice(cut)}`
}

/**
 * What a page may load. The door's own origin stands explicitly, because a
 * sandboxed frame has no `'self'` to speak of; `https:` opens the network
 * the way an application needs it. Posting a form remains refused: a page
 * has no business collecting anything on anyone's behalf.
 */
export const contentPolicy = (origin: string): string =>
  [
    `default-src ${origin} https: data: blob:`,
    `script-src ${origin} https: 'unsafe-inline' data: blob:`,
    `style-src ${origin} https: 'unsafe-inline' data:`,
    `img-src ${origin} https: data: blob:`,
    `font-src ${origin} https: data:`,
    `media-src ${origin} https: data: blob:`,
    `connect-src ${origin} https: data: blob:`,
    "form-action 'none'",
  ].join("; ")
