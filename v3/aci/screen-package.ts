import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { isSafePath } from "./written-screen.ts"

/**
 * A SCREEN PACKAGE: many files standing as one block (§11 manifest).
 *
 * A screen written as one self-contained document has no directory around
 * it, so a relative path to a sibling resolves to nothing and dies
 * silently. That ceiling is what a package lifts: modules, styles, data,
 * shaders — anything a real application is made of — addressed by the
 * paths its own source already uses.
 *
 * The shape is the manifest pattern the contract already carries: ONE
 * message whose first part is a JSON map from path to INDEX, followed by
 * the file parts in that order. The values index the parts and are never
 * disguised block ids: the parts themselves pin every file, so the whole
 * package is one address, and a package cannot half-exist.
 *
 * A package is immutable, like every block. A new version is a new
 * manifest — and pointing `screen/<head>` at it is how a Head changes the
 * face it wears, with no bytes rewritten anywhere.
 */
export type ScreenPackage = Readonly<{
  /** Path to the block holding that file's bytes, in the manifest's order. */
  files: ReadonlyMap<string, string>
  /** The file a bare `/ui/<manifest>/` request opens: `index.html` when the
   * author wrote one, else the first page in the manifest. A package with
   * no page is a bundle of files and wears no face. */
  entry?: string
}>

const HTML = /\.x?html?5?$/i

/** The manifest's own payload, as the machine writes it: the map first,
 * then one block part per file, in the map's declared order. */
export const packagePayload = (files: readonly Readonly<{ path: string; block: string }>[]): JsonValue => {
  const index: { [path: string]: JsonValue } = {}
  files.forEach((file, at) => {
    index[file.path] = at
  })
  return {
    role: "assistant",
    parts: [
      { kind: "json", value: { package: index } },
      ...files.map((file) => ({ kind: "block", block: file.block })),
    ],
  } as unknown as JsonValue
}

/**
 * Read a manifest back. Structure only — a map of paths to positions and
 * the parts they point at. A path that could climb out of its package is
 * refused here, where the package is read, so no door downstream has to
 * remember to check.
 */
export const readPackage = (payload: JsonValue): ScreenPackage | undefined => {
  if (!isJsonObject(payload)) return undefined
  const parts = payload["parts"]
  if (!Array.isArray(parts) || parts.length < 2) return undefined
  const head = parts[0]
  if (!isJsonObject(head) || head["kind"] !== "json" || !isJsonObject(head["value"])) return undefined
  const index = head["value"]["package"]
  if (!isJsonObject(index)) return undefined
  const blocks: string[] = []
  for (const part of parts.slice(1)) {
    if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return undefined
    blocks.push(part["block"])
  }
  const files = new Map<string, string>()
  for (const path of Object.keys(index)) {
    const at = index[path]
    if (typeof at !== "number" || !Number.isInteger(at) || at < 0 || at >= blocks.length) return undefined
    if (!isSafePath(path)) return undefined
    files.set(path, blocks[at]!)
  }
  if (files.size === 0) return undefined
  const entry = files.has("index.html") ? "index.html" : [...files.keys()].find((path) => HTML.test(path))
  return entry === undefined ? { files } : { files, entry }
}

/**
 * Files a package REFERENCES and does not contain.
 *
 * A page in a package addresses its siblings by relative path — that is
 * the whole reason a package exists. A path that names nothing loads
 * nothing, and the browser says so to itself: a live tape shipped a game
 * whose `index.html` pulled `./app.js` that was never written into the
 * package, and the user got a dark screen with a HUD and no game while the
 * author believed it had shipped three files.
 *
 * Only UNAMBIGUOUS references are read: the `src`/`href` an element is
 * loaded by, and a static module import. What is built at runtime is not
 * guessed at — a fact invented here would be worse than the silence.
 */
const REFERENCES = [
  /\b(?:src|href)\s*=\s*["']([^"'>]+)["']/gi,
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
]

const relative = (target: string): string | undefined => {
  const trimmed = target.trim()
  if (trimmed === "" || trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.includes("://")) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined
  const path = trimmed.replace(/^\.\//, "").split(/[?#]/)[0]!
  return path === "" || !isSafePath(path) ? undefined : path
}

export const danglingReferences = (
  files: readonly Readonly<{ path: string; text: string }>[],
  held: ReadonlySet<string>,
): readonly Readonly<{ from: string; target: string }>[] => {
  const missing: { from: string; target: string }[] = []
  for (const file of files) {
    for (const pattern of REFERENCES) {
      for (const match of file.text.matchAll(pattern)) {
        const target = relative(match[1] ?? "")
        if (target === undefined || held.has(target)) continue
        if (!missing.some((seen) => seen.from === file.path && seen.target === target)) {
          missing.push({ from: file.path, target })
        }
      }
    }
  }
  return missing
}
