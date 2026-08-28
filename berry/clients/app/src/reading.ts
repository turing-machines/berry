import { mediaEssence } from "../../../server/wire.ts"

export type Reading = "code" | "markdown" | "text"

const CODE_EXTENSIONS = new Set([
  "bash", "c", "cc", "cpp", "cs", "css", "diff", "go", "h", "hpp", "html", "ini", "java", "js", "json", "jsx", "kt", "lua", "mjs", "mts", "patch", "php", "pl", "py", "r", "rb", "rs", "scss", "sh", "sql", "svg", "swift", "toml", "ts", "tsx", "xml", "yaml", "yml", "zsh",
])

const extensionOf = (name: string): string => {
  const base = name.split("/").pop() ?? name
  const at = base.lastIndexOf(".")
  return (at < 0 ? base : base.slice(at + 1)).toLowerCase()
}

/** Declared media type is authority; a worn name only selects a richer
 * reading inside the textual family. HTML is source, never execution. */
export const readingOf = (name: string, mediaType: string): Reading | undefined => {
  const type = mediaEssence(mediaType)
  const extension = extensionOf(name)
  if (type === "text/markdown" || extension === "md" || extension === "markdown") return "markdown"
  if (type === "application/json" || type === "application/xml" || type === "text/html" || CODE_EXTENSIONS.has(extension)) return "code"
  if (type.startsWith("text/")) return "text"
  return undefined
}
