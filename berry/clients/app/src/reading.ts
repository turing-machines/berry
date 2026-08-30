import { mediaEssence } from "../../../server/wire.ts"

export type Reading = "code" | "markdown" | "text"

const CODE_EXTENSIONS = new Set([
  "bash", "c", "cc", "cpp", "cs", "css", "diff", "go", "h", "hpp", "html", "ini", "java", "js", "json", "jsx", "kt", "lua", "mjs", "mts", "patch", "php", "pl", "py", "r", "rb", "rs", "scss", "sh", "sql", "svg", "swift", "toml", "ts", "tsx", "xml", "yaml", "yml", "zsh",
])

/** Extension → highlight.js language name (the legacy's table). The
 * table serves the highlighter a definite answer where the name carries
 * one; an unknown extension still READS — auto-detection downstream —
 * it just is not named here. */
const LANGUAGE_BY_EXTENSION: Readonly<{ [extension: string]: string }> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "csharp",
  css: "css",
  scss: "scss",
  xml: "xml",
  svg: "xml",
  html: "xml",
  htm: "xml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  sql: "sql",
  php: "php",
  lua: "lua",
  r: "r",
  pl: "perl",
  diff: "diff",
  patch: "diff",
  // raw markdown highlights as source; readingOf answers "markdown"
  // for these BEFORE this table is consulted, so the reading stands
  md: "markdown",
  markdown: "markdown",
  dockerfile: "dockerfile",
  makefile: "makefile",
}

/** The named language of a file, when its name carries one. */
export const languageOf = (name: string): string | undefined => LANGUAGE_BY_EXTENSION[extensionOf(name)]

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
