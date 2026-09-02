import MarkdownIt from "markdown-it"
import type { AddressPiece } from "./address.ts"
import { spell } from "./address.ts"

/**
 * THE ONE MARKDOWN PIPELINE, as a factory (the legacy's, verbatim in
 * law): markdown-it parses, the injected colorer paints fences —
 * prose.ts binds it to highlight.js for the web glass (the vendor's
 * published types reference the DOM lib whole, poison for the
 * node-typed law tests this factory witnesses under), and every prose
 * surface draws through that ONE bound instance; never a hand-rolled
 * grammar, never a second instance with different rules. The laws live
 * here: raw HTML in a message is ESCAPED — words can never script the
 * glass — and only an absolute HTTP(S) link leaves beside the conversation.
 * Relative and foreign-scheme destinations are unresolved data, never an OS
 * launch. A local artifact opens only after feed.ts resolves its typed edge.
 */
export type FenceColorer = (source: string, language: string) => string

/** The one egress classifier shared by explicit and linkified Markdown.
 * No base is supplied: a relative path is intentionally not promoted into
 * the app's `berry://` origin. */
export const externalHttp = (href: string): boolean => {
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
      try {
        return color(source, language)
      } catch {
        return ""
      }
    },
  })
  // Classify after inline parsing so explicit and linkified links obey one
  // policy. A typed local artifact has already become a media/address segment
  // before this renderer. Anything local that remains is unproven and loses
  // anchor semantics rather than resolving against berry://app. THE PICTURE
  // LAW holds the same way: a picture the record serves was drawn where its
  // reference stood before the words reached this pipeline, so an image
  // form that remains names nothing the glass holds — it reads as the
  // words the model wrote (its alt, else its destination), never as an
  // <img> the browser would fetch and fail (a streaming answer once wore a
  // broken-picture glyph beside every picture until the record landed, and
  // kept it when the reference never resolved).
  markdown.core.ruler.after("inline", "berry-link-policy", (state) => {
    for (const token of state.tokens) {
      if (token.type !== "inline" || token.children === null) continue
      const closeTags: string[] = []
      for (const child of token.children) {
        if (child.type === "image") {
          const src = child.attrGet("src")
          const alt = child.content.trim()
          child.type = "text"
          child.tag = ""
          child.attrs = null
          child.children = null
          child.content = alt !== "" ? alt : typeof src === "string" ? src : ""
        } else if (child.type === "link_open") {
          const href = child.attrGet("href")
          const outside = externalHttp(typeof href === "string" ? href : "")
          closeTags.push(outside ? "a" : "span")
          if (outside) {
            child.attrSet("target", "_blank")
            child.attrSet("rel", "noopener")
          } else {
            child.tag = "span"
            child.attrs = (child.attrs ?? []).filter(([name]) => name !== "href")
            child.attrSet("class", "unresolved-link")
          }
        } else if (child.type === "link_close") {
          child.tag = closeTags.pop() ?? "span"
        }
      }
    }
  })
  return markdown
}

/**
 * THE FLOW WEAVE: chat prose arrives as PIECES — words interleaved with
 * addresses (address.ts is the one reader) — and an address must render
 * as the glass's one address face inside the rendered prose, mid-
 * sentence included. The weave carries each address through the
 * markdown pipeline as an inert private-use sentinel the escaper cannot
 * touch, then replaces every sentinel in the rendered HTML with the one
 * anchor spelling; the drawing surface delegates anchor taps back to
 * the same opener AddressLink uses. Two renderers of one flow — plain
 * pieces on native, woven markdown on web — one address face each.
 */
const MARK = /\uE000(\d+)\uE001/g
const STRAY = /[\uE000\uE001]/g

export type FlowLink = Readonly<{ address: string; label?: string }>

export const weaveFlow = (pieces: readonly AddressPiece[]): Readonly<{ text: string; links: readonly FlowLink[] }> => {
  const links: FlowLink[] = []
  const text = pieces
    .map((piece) => {
      if (piece.kind === "text") return piece.text.replace(STRAY, "")
      links.push({ address: piece.address, ...(piece.label === undefined ? {} : { label: piece.label }) })
      return `\uE000${links.length - 1}\uE001`
    })
    .join("")
  return { text, links }
}

/** The one HTML escape: characters that could script the glass die,
 * in text and attribute positions alike. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** Replace every sentinel with the one anchor face of its address. */
export const wovenHtml = (rendered: string, links: readonly FlowLink[]): string =>
  rendered.replace(MARK, (_match, at: string) => {
    const link = links[Number(at)]
    if (link === undefined) return ""
    return `<a class="addr" data-address="${escapeHtml(link.address)}" href="#">${escapeHtml(link.label ?? spell(link.address))}</a>`
  })
