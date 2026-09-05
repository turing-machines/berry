import MarkdownIt from "markdown-it"

export type FenceColorer = (source: string, language: string) => string

const externalHttp = (href: string): boolean => {
  try {
    const protocol = new URL(href).protocol
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

export const buildMarkdown = (color: FenceColorer) => {
  const markdown = new MarkdownIt({
    linkify: true,
    highlight: (source, language): string => {
      try { return color(source, language) } catch { return "" }
    },
  })
  markdown.core.ruler.after("inline", "berry-link-policy", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline" || token.children === null) continue
      const closeTags: string[] = []
      for (const child of token.children) {
        if (child.type === "image") {
          const rawSource = child.attrGet("src")
          const source = rawSource === null ? "" : String(rawSource)
          child.type = "text"
          child.tag = ""
          child.attrs = null
          child.children = null
          child.content = child.content.trim() || source
        } else if (child.type === "link_open") {
          const rawHref = child.attrGet("href")
          const outside = externalHttp(rawHref === null ? "" : String(rawHref))
          closeTags.push(outside ? "a" : "span")
          if (outside) {
            child.attrSet("target", "_blank")
            child.attrSet("rel", "noopener")
          } else {
            child.tag = "span"
            child.attrs = (child.attrs ?? []).filter(([name]) => name !== "href")
          }
        } else if (child.type === "link_close") child.tag = closeTags.pop() ?? "span"
      }
    }
  })
  return markdown
}

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)
