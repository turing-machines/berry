import MarkdownIt from "markdown-it"

/** Publication and rendering read the same Markdown grammar; quoted code is never a link. */
export const createMarkdown = () => new MarkdownIt({ linkify: true })
export const markdownReader = createMarkdown()

/** References belong in link destinations, not in the words of an answer. */
export const proseReferences = (text: string): readonly string[] => markdownReader.parse(text, {}).flatMap(token =>
  (token.children ?? []).filter(child => child.type === "text" || child.type === "code_inline")
    .flatMap(child => [...child.content.matchAll(/\b(?:sha256:[a-f0-9]{12,64}|[a-f0-9]{64})\b/g)].map(match => match[0])))

type FileReference = Readonly<{ address: string; name?: string; path?: string }>

/** A path selects only an observed version; ambiguous basenames never pick a file by luck. */
export const resolveFile = <T extends FileReference>(target: string, files: readonly T[]): T | undefined => {
  let name: string
  try { name = decodeURIComponent(target) } catch { return undefined }
  const reference = /^sha256:([0-9a-f]{12,64})$/.exec(name)
  if (reference === null && (/^[a-z][a-z0-9+.-]*:/i.test(name) || name.split("/").includes(".."))) return undefined
  name = name.replace(/^\.\//, "")
  const matches = files.filter(file => reference !== null ? file.address.startsWith(reference[1]!)
    : file.path === name || file.name === name || (!name.startsWith("/") && file.path?.endsWith(`/${name}`)))
  return new Set(matches.map(file => file.address)).size === 1 ? matches[0] : undefined
}

/** The files deliberately named in prose, not every address available to the model. */
export const publishedFiles = <T extends FileReference & Readonly<{ mediaType: string }>>(text: string, files: readonly T[]): readonly T[] => {
  const published = new Map<string, T>()
  for (const token of markdownReader.parse(text, {})) for (const [index, child] of (token.children ?? []).entries()) {
    const target = child.type === "link_open" ? child.attrGet("href") : child.type === "image" ? child.attrGet("src")
      : child.type === "code_inline" && !child.content.startsWith("sha256:") ? child.content : null
    const file = target === null ? undefined : resolveFile(String(target), files)
    if (file === undefined || child.type === "image" && !file.mediaType.startsWith("image/")) continue
    let label = child.type === "image" ? child.content : ""
    if (child.type === "link_open") for (const next of token.children!.slice(index + 1)) {
      if (next.type === "link_close") break
      if (next.type === "text" || next.type === "code_inline") label += next.content
    }
    const name = label.trim().replaceAll("\\", "/").split("/").at(-1)!.slice(0, 200)
    if (!published.has(file.address)) published.set(file.address, file.name !== undefined || name === "" ? file : { ...file, name })
  }
  return [...published.values()]
}
