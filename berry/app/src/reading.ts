/**
 * WHAT A FILE READS AS: the pure decision behind the document reader.
 * A block's declared media type and its worn name (§3.7: presentation
 * metadata) resolve into a reading — markdown renders, code
 * highlights, text flows, anything else has no textual reading and
 * stays an object with an open action. Pure and table-driven, so the
 * decision witnesses without a browser; the drawing lives in
 * doc-view.tsx.
 */
export type Reading = "markdown" | "code" | "text"

/** Extension → highlight.js language name. The table serves the
 * highlighter a definite answer where the name carries one; an unknown
 * extension still READS (auto-detection downstream), it just is not
 * named here. */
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
  /** Raw markdown highlights as source; readingOf answers "markdown"
   * for these BEFORE this table is consulted, so the reading stands. */
  md: "markdown",
  markdown: "markdown",
  dockerfile: "dockerfile",
  makefile: "makefile",
}

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown"])

/** Media types that read as text although they do not say `text/`. */
const TEXTUAL_TYPES = new Set([
  "application/json",
  "application/javascript",
  "application/typescript",
  "application/xml",
  "application/x-sh",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/x-httpd-php",
])

export const extensionOf = (name: string): string => {
  const base = name.split("/").pop() ?? name
  const at = base.lastIndexOf(".")
  return at <= 0 ? base.toLowerCase() : base.slice(at + 1).toLowerCase()
}

/** The named language of a file, when its name carries one. */
export const languageOf = (name: string): string | undefined => LANGUAGE_BY_EXTENSION[extensionOf(name)]

const bareType = (mediaType: string): string => (mediaType.split(";")[0] ?? mediaType).trim().toLowerCase()

/** §12.2's substrate-drawn list at the glass: which raster lane draws
 * these bytes. Image, video, audio and pdf are the substrate's own —
 * the frame door redirects their faces to byte egress, the raster the
 * browser already owns — and the glass mirrors that one enumeration;
 * everything else is a faceless file. ONE decider: every surface
 * switches on the kind, none re-decides from the media type. */
export type MediaKind = "image" | "video" | "audio" | "pdf" | "file"

export const mediaKindOf = (mediaType: string): MediaKind => {
  const type = bareType(mediaType)
  if (type.startsWith("image/")) return "image"
  if (type.startsWith("video/")) return "video"
  if (type.startsWith("audio/")) return "audio"
  if (type === "application/pdf") return "pdf"
  return "file"
}

/** The one decision: how this file reads, or undefined when it has no
 * textual reading. text/html reads as CODE — §12.4: opening evidence
 * is READING, raw source in the reader; the LIVE face belongs to
 * presentation alone (a name under screen/*), never to a tap on
 * history. */
export const readingOf = (name: string, mediaType: string): Reading | undefined => {
  const type = bareType(mediaType)
  if (type === "text/html") return "code"
  const extension = extensionOf(name)
  if (type === "text/markdown" || MARKDOWN_EXTENSIONS.has(extension)) return "markdown"
  if (LANGUAGE_BY_EXTENSION[extension] !== undefined) return "code"
  if (type.startsWith("text/") || TEXTUAL_TYPES.has(type)) return "text"
  return undefined
}
