import { externalHttpUrl } from "../../../utils/url.cjs"
import MarkdownIt from "markdown-it"
import { screenAddress } from "./screen-link.ts"

export type FenceColorer = (source: string, language: string) => string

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
          const outside = externalHttpUrl(rawHref === null ? "" : String(rawHref)) !== undefined
          const screen = screenAddress(String(rawHref ?? ""))
          closeTags.push(outside || screen !== undefined ? "a" : "span")
          if (screen !== undefined) {
            child.attrSet("href", "#screen")
            child.attrSet("data-screen", screen)
          } else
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
