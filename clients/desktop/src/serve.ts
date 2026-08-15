import { extname, resolve, sep } from "node:path"

/**
 * The custom-protocol bundle server's PURE laws (research/
 * glass-market.md §2: raw `file://` breaks SPA routing — the
 * electron-serve pattern):
 *
 *  - every request resolves INSIDE the bundle root or not at all —
 *    traversal is refused by construction (a `..` segment or an
 *    escape past the root has no representation), never caught late;
 *  - a path whose last segment has no file extension is an SPA route
 *    and serves the app shell (index.html) — the exported web app
 *    owns its own routing;
 *  - the empty path is the app itself.
 */
export const resolveBundlePath = (root: string, pathname: string): string | undefined => {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return undefined
  }
  if (decoded.includes("\0")) return undefined
  const relative = decoded.replace(/^\/+/, "")
  if (relative.split("/").includes("..")) return undefined
  const rootAbs = resolve(root)
  const wantsRoute = relative === "" || extname(relative) === ""
  const target = wantsRoute ? resolve(rootAbs, "index.html") : resolve(rootAbs, relative)
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) return undefined
  return target
}

/** The served type comes from the path the SHELL resolved, never from
 * sniffing bytes — the §11.7 law at this door too. */
const TYPES: Readonly<{ [ext: string]: string }> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
}

export const contentTypeOf = (path: string): string => TYPES[extname(path).toLowerCase()] ?? "application/octet-stream"
