import MarkdownIt from "markdown-it"

/**
 * §12.2: the DOCUMENT reading — the frame door's markdown-to-html
 * projection, seated here because vendor wire stops at adapters
 * (§17.1): composition hands it to the door, and a door composed
 * without one still faces text readable. ONE vendor across the system:
 * the glass's prose factory (clients/glass/src/markdown.ts) and this reading
 * share markdown-it and the same laws — two instances forced by the
 * process boundary, never two grammars. THE DOCUMENT FACE EXECUTES
 * NOTHING: raw html inside markdown shows as visible text (the
 * vendor's resting default, not a flag someone can drop) and a
 * dangerous protocol never becomes an href; a reading is not a
 * runtime — a model that wants a live page stores text/html. A link
 * leaves BESIDE the document, the same law the glass states.
 */
const markdown = new MarkdownIt({ linkify: true })
const renderToken: NonNullable<typeof markdown.renderer.rules.link_open> = (tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options)
const defaultLink = markdown.renderer.rules.link_open ?? renderToken
markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx]?.attrSet("target", "_blank")
  tokens[idx]?.attrSet("rel", "noopener")
  return defaultLink(tokens, idx, options, env, self)
}

export const renderMarkdown = (text: string): string => markdown.render(text)
