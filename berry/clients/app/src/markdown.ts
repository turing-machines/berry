import { externalHttpUrl } from "../../../utils/url.cjs"
import MarkdownIt from "markdown-it"
import { referenceLink } from "./screen-link.ts"

export type FenceColorer = (source: string, language: string) => string
export type MarkdownMedia = Readonly<{
  resolve(target: string): Readonly<{ address: string; mediaType: string; uri: string }> | undefined
  inline: Set<string>
  linked: Set<string>
  names?: Map<string, string>
  screens?: boolean
}>

/** The parser that reads a text and draws nothing: which links are prose, where a reply's top-level breaks fall
 * (reply-sections.ts). Its block rules are the drawing instance's own, `buildMarkdown` adding none, so a break it reads
 * is a break the page draws. */
export const markdownReader = new MarkdownIt({ linkify: true })
/** Only actual prose links qualify; code blocks, inline code and image URLs do not. */
export function previewLinks(text: string): readonly string[] {
  const links = new Set<string>()
  for (const token of markdownReader.parse(text, {})) for (const [index, child] of (token.children ?? []).entries()) {
    if (child.type !== "link_open") continue
    // Linkify can split userinfo into a host-shaped link followed by ':password@host'.
    if (child.markup === "linkify" && /^[^\s]*@/.test(token.children?.[index + 3]?.content ?? "")) continue
    const raw = externalHttpUrl(String(child.attrGet("href") ?? ""))
    if (!raw || raw.length > 2048) continue
    const url = new URL(raw)
    if (url.username || url.password || url.port || url.hostname === "localhost") continue
    url.hash = ""
    links.add(url.href)
    if (links.size === 3) return [...links]
  }
  return [...links]
}

export const buildMarkdown = (color: FenceColorer) => {
  const markdown = new MarkdownIt({
    linkify: true,
    highlight: (source, language): string => {
      try { return color(source, language) } catch { return "" }
    },
  })
  markdown.core.ruler.after("inline", "berry-link-policy", (state) => {
    const media = state.env as MarkdownMedia | undefined
    for (const token of state.tokens) {
      if (token.type !== "inline" || token.children === null) continue
      const closeTags: string[] = []
      for (const child of token.children) {
        if (child.type === "image") {
          const rawSource = child.attrGet("src")
          const source = rawSource === null ? "" : String(rawSource)
          const file = media?.resolve?.(source)
          if (file?.mediaType.startsWith("image/")) {
            child.attrSet("src", file.uri)
            child.attrSet("data-media", file.address)
            media!.inline.add(file.address)
            continue
          }
          child.type = "text"
          child.tag = ""
          child.attrs = null
          child.children = null
          child.content = child.content.trim() || source
        } else if (child.type === "code_inline") {
          const file = media?.resolve?.(child.content)
          if (file !== undefined && !child.content.startsWith("sha256:")) {
            child.type = "berry_file"
            child.attrSet("data-media", file.address)
            media!.linked.add(file.address)
          }
        } else if (child.type === "link_open") {
          const rawHref = child.attrGet("href")
          const outside = externalHttpUrl(rawHref === null ? "" : String(rawHref)) !== undefined
          const opened = media?.screens === false ? undefined : referenceLink(String(rawHref ?? ""))
          const file = media?.resolve?.(String(rawHref ?? ""))
          closeTags.push(outside || opened !== undefined || file !== undefined ? "a" : "span")
          if (file !== undefined) {
            child.attrSet("href", "#media")
            child.attrSet("data-media", file.address)
            media!.linked.add(file.address)
          } else if (opened !== undefined) {
            // One law for what a link opens: the kind names the pane, the address the value.
            child.attrSet("href", `#${opened.kind}`)
            child.attrSet(`data-${opened.kind}`, opened.address)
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
  const renderImage = markdown.renderer.rules.image!
  const renderLink = markdown.renderer.rules.link_open
  markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const media = env as MarkdownMedia | undefined
    const address = tokens[index]?.attrGet("data-media")
    if (address !== null && address !== undefined) {
      let label = ""
      for (let at = index + 1; at < tokens.length && tokens[at]?.type !== "link_close"; at++) {
        const token = tokens[at]!
        if (token.type === "text" || token.type === "code_inline") label += token.content
      }
      if (label.trim() !== "") media?.names?.set(String(address), label.trim().replaceAll("\\", "/").split("/").at(-1)!.slice(0, 200))
    }
    return renderLink === undefined ? self.renderToken(tokens, index, options) : renderLink(tokens, index, options, env, self)
  }
  markdown.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index]!
    const address = token.attrGet("data-media")
    const image = renderImage(tokens, index, options, env, self)
    return address === null ? image : `<a href="#media" data-media="${markdown.utils.escapeHtml(String(address))}">${image}</a>`
  }
  markdown.renderer.rules.berry_file = (tokens, index) => {
    const token = tokens[index]!
    return `<a href="#media" data-media="${markdown.utils.escapeHtml(String(token.attrGet("data-media")))}"><code>${markdown.utils.escapeHtml(token.content)}</code></a>`
  }
  return markdown
}
