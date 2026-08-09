/**
 * What a live screen is allowed to do, decided once for every surface that
 * hosts one. Pure: no React, no platform — so the laws below are witnessed
 * from the root suite, and the two hosts (a sandboxed iframe on web, a
 * WebView on native) differ only in the frame they hang them on.
 *
 * On web the browser enforces the sandbox for us. Off web there is no
 * `sandbox` attribute, so the same isolation is assembled by hand: a
 * content policy injected before the page runs, and navigation refused
 * anywhere but the bytes this machine served. A screen computes and
 * paints; it never becomes a browser.
 */

/** The one way back, on every host: the page reports an act, the host
 * hands it to the reader both lanes already share. */
export const SCREEN_EVENT_CHANNEL = "berry-screen-event"

/**
 * Where a screen MAY go. It was served from this machine's origin and has
 * no business anywhere else: a link, a redirect, a form post to the open
 * internet is a page trying to be a browser. Same-page fragments and the
 * document it already is stay allowed, because those are not navigation.
 */
export const allowsNavigation = (serverUrl: string, url: string): boolean => {
  if (url === "about:blank") return true
  let origin: string
  try {
    origin = new URL(serverUrl).origin
  } catch {
    return false
  }
  try {
    return new URL(url, serverUrl).origin === origin
  } catch {
    return false
  }
}

/**
 * The bridge, injected before the page's own script runs. A page writes
 * `parent.postMessage({event}, "*")` — the one gesture the seed teaches
 * and the web lane hears natively. Off web there is no parent window, so
 * this shim IS the parent: the same call, the same payload, delivered to
 * the host that has no `message` channel of its own.
 *
 * It teaches the page nothing new and asks it for nothing: a screen
 * written for the web lane runs here byte for byte. What the page MAY do
 * is not decided here at all — it rides with the bytes as the door's own
 * content policy, so no host is trusted to apply it.
 */
export const bridgeScript = (): string =>
  [
    "(function () {",
    "  var host = window.ReactNativeWebView;",
    "  if (!host) return;",
    "  var send = function (data) {",
    "    try { host.postMessage(JSON.stringify(data)); } catch (error) { host.postMessage('null'); }",
    "  };",
    "  var parentShim = { postMessage: function (data) { send(data); } };",
    "  try { Object.defineProperty(window, 'parent', { get: function () { return parentShim; } }); } catch (error) {}",
    "  window.top = parentShim;",
    "})();",
    "true;",
  ].join("\n")

/**
 * What the host received from a page, back as the value the shared reader
 * expects. The bridge can only carry strings, so the JSON it wrapped is
 * unwrapped here — and a page that spoke nonsense reads as absence, never
 * as a half-act.
 */
export const spokenByScreen = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}
