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
 * glass — and a link leaves beside the conversation, never navigating
 * it away.
 */
export type FenceColorer = (source: string, language: string) => string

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
  // A link opens BESIDE the glass: the conversation is the document
  // and navigation must never take it away.
  const renderToken: NonNullable<typeof markdown.renderer.rules.link_open> = (tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options)
  const defaultLink = markdown.renderer.rules.link_open ?? renderToken
  markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx]?.attrSet("target", "_blank")
    tokens[idx]?.attrSet("rel", "noopener")
    return defaultLink(tokens, idx, options, env, self)
  }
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
