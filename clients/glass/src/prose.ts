import hljs from "highlight.js/lib/common"

import { buildMarkdown } from "./markdown"

/**
 * THE WEB GLASS'S ONE PROSE INSTANCE: the markdown factory bound to
 * highlight.js, stated once and drawn by every prose surface — the
 * chat bubbles and the document reader alike. Split from markdown.ts
 * only because the vendor's published types reference the DOM lib
 * whole; the pipeline's laws witness against the factory.
 */
const markdown = buildMarkdown((source, language): string => {
  if (language !== "" && hljs.getLanguage(language) !== undefined) {
    return hljs.highlight(source, { language }).value
  }
  return ""
})

export const renderMarkdown = (text: string): string => markdown.render(text)
