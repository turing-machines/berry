import hljs from "highlight.js/lib/common"

import { buildMarkdown } from "./markdown.ts"
import { MONO_STACK, varTokens } from "./palette.ts"
import { languageOf } from "./reading.ts"

/**
 * THE WEB GLASS'S ONE PROSE INSTANCE: the markdown factory bound to
 * highlight.js, stated once and drawn by every prose surface — the
 * chat flow and the document reader alike. Split from markdown.ts only
 * because the vendor's published types reference the DOM lib whole;
 * the pipeline's laws witness against the factory.
 */
const markdown = buildMarkdown((source, language): string => {
  if (language !== "" && hljs.getLanguage(language) !== undefined) {
    return hljs.highlight(source, { language }).value
  }
  return ""
})

export const renderMarkdown = (text: string): string => markdown.render(text)

/** Auto-detection is a luxury priced by size: a named language always
 * colors, an anonymous SMALL file is worth a guess, and a large one
 * stays escaped monochrome — highlightAuto over megabytes once froze
 * the pane. */
const AUTO_DETECT_CAP = 256 * 1024

export const highlightCode = (source: string, name: string): string => {
  const language = languageOf(name)
  if (language !== undefined && hljs.getLanguage(language) !== undefined) {
    try {
      return hljs.highlight(source, { language }).value
    } catch {
      // fall through to the size-priced guess
    }
  }
  if (source.length <= AUTO_DETECT_CAP) {
    try {
      return hljs.highlightAuto(source).value
    } catch {
      // fall through to escaped monochrome
    }
  }
  return source.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`)
}

const color = varTokens()
const MONO = MONO_STACK

/** The prose typography and the highlight palette (github theme values
 * from highlight.js, stated once) — scoped under .doc so the page
 * around it stays untouched. `.doc.chat` is the flow fit: the words sit
 * flush against the feed's own spacing. `.addr` is the one address
 * anchor the weave mints (markdown.ts); it wears AddressLink's exact
 * face — accent ink, mono — and the surface's delegation opens it. */
const DOC_CSS = `
.doc { font: 15px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif; color: ${color.ink}; word-wrap: break-word; min-width: 0; }
.doc h1, .doc h2, .doc h3, .doc h4 { line-height: 1.3; margin: 1.2em 0 0.5em; font-weight: 650; }
.doc h1 { font-size: 1.6em; } .doc h2 { font-size: 1.35em; } .doc h3 { font-size: 1.15em; }
.doc p, .doc ul, .doc ol { margin: 0.5em 0; }
.doc ul, .doc ol { padding-left: 1.5em; }
.doc a { color: ${color.accent}; text-decoration: underline; text-underline-offset: 2px; }
.doc a.addr { font-family: ${MONO}; font-size: 0.9em; text-decoration: none; }
.doc blockquote { margin: 0.6em 0; padding: 0.1em 1em; border-left: 3px solid ${color.border}; color: ${color.inkSecondary}; }
.doc code { font-family: ${MONO}; font-size: 0.9em; background: ${color.codeFill}; border-radius: 4px; padding: 0.1em 0.35em; }
.doc pre { background: ${color.codeFill}; border-radius: 10px; padding: 12px; overflow-x: auto; }
.doc pre code { background: none; padding: 0; font-size: 12.5px; line-height: 1.55; }
.doc table { border-collapse: collapse; margin: 0.6em 0; display: block; overflow-x: auto; max-width: 100%; }
.doc th, .doc td { border: 1px solid ${color.border}; padding: 4px 10px; }
.doc img { max-width: 100%; }
.doc hr { border: none; border-top: 1px solid ${color.border}; margin: 1em 0; }
.doc.chat > :first-child { margin-top: 0; }
.doc.chat > :last-child { margin-bottom: 0; }
.code { font-family: ${MONO}; font-size: 12.5px; line-height: 1.55; color: ${color.ink}; white-space: pre; }
.codewrap { display: flex; align-items: flex-start; }
.gutter { font-family: ${MONO}; font-size: 12.5px; line-height: 1.55; color: ${color.inkFaint}; text-align: right; white-space: pre; user-select: none; padding-right: 10px; margin-right: 12px; border-right: 1px solid ${color.border}; flex-shrink: 0; }
.codepane { flex: 1; overflow-x: auto; min-width: 0; }
.hljs-comment,.hljs-quote{color:#6a737d}
.hljs-keyword,.hljs-selector-tag{color:#d73a49}
.hljs-string,.hljs-attr,.hljs-template-tag{color:#032f62}
.hljs-number,.hljs-literal,.hljs-symbol,.hljs-bullet,.hljs-meta{color:#005cc5}
.hljs-title,.hljs-function,.hljs-section,.hljs-name{color:#6f42c1}
.hljs-type,.hljs-class,.hljs-built_in{color:#e36209}
.hljs-emphasis{font-style:italic}
.hljs-strong{font-weight:600}
.hljs-addition{color:#22863a;background:#f0fff4}
.hljs-deletion{color:#b31d28;background:#ffeef0}
`

/** The dark code palette follows the SAME three-state resolution as
 * the tokens (palette.ts): the system's media query decides unless the
 * root pins `data-theme` — a pinned light once kept the pale dark
 * colors on a white page and the code sank into the background. */
const HLJS_DARK_RULES: readonly (readonly [string, string])[] = [
  [".hljs-comment,.hljs-quote", "color:#8b949e"],
  [".hljs-keyword,.hljs-selector-tag", "color:#ff7b72"],
  [".hljs-string,.hljs-attr,.hljs-template-tag", "color:#a5d6ff"],
  [".hljs-number,.hljs-literal,.hljs-symbol,.hljs-bullet,.hljs-meta", "color:#79c0ff"],
  [".hljs-title,.hljs-function,.hljs-section,.hljs-name", "color:#d2a8ff"],
  [".hljs-type,.hljs-class,.hljs-built_in", "color:#ffa657"],
  [".hljs-addition", "color:#aff5b4;background:#033a16"],
  [".hljs-deletion", "color:#ffdcd7;background:#67060c"],
]

const scopedDarkCode = (scope: string): string =>
  HLJS_DARK_RULES.map(
    ([selectors, declaration]) =>
      `${selectors
        .split(",")
        .map((selector) => `${scope} ${selector}`)
        .join(",")}{${declaration}}`,
  ).join("\n")

export const PROSE_CSS = `${DOC_CSS}\n${scopedDarkCode(':root[data-theme="dark"]')}\n@media (prefers-color-scheme: dark){\n${scopedDarkCode(':root:not([data-theme="light"])')}\n}`
