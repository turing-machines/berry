import hljs from "highlight.js/lib/common"
import { buildMarkdown, type MarkdownMedia } from "./markdown.ts"
import { escapeHtml } from "../../../utils/html.ts"
import { MONO_STACK, varTokens } from "./palette.ts"

const markdown = buildMarkdown((source, language): string => {
  if (language !== "" && hljs.getLanguage(language) !== undefined) return hljs.highlight(source, { language }).value
  return escapeHtml(source)
})

export const renderMarkdown = (text: string, media?: MarkdownMedia): string => markdown.render(text, media)

const color = varTokens()
export const PROSE_CSS = `
.doc{font:15px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif;color:${color.ink};word-wrap:break-word;min-width:0}
.doc h1,.doc h2,.doc h3,.doc h4{line-height:1.3;margin:1.2em 0 .5em;font-weight:650}
.doc h1{font-size:1.6em}.doc h2{font-size:1.35em}.doc h3{font-size:1.15em}
.doc p,.doc ul,.doc ol{margin:.5em 0}.doc ul,.doc ol{padding-left:1.5em}
.doc a{color:${color.accent};text-decoration:underline;text-underline-offset:2px}
.doc img{display:block;max-width:100%;height:auto;border-radius:10px;margin:10px 0}
.doc blockquote{margin:.6em 0;padding:.1em 1em;border-left:3px solid ${color.border};color:${color.inkSecondary}}
.doc code{font-family:${MONO_STACK};font-size:.9em;background:${color.codeFill};border-radius:4px;padding:.1em .35em}
.doc pre{background:${color.codeFill};border-radius:10px;padding:12px;overflow-x:auto}
.doc pre code{background:none;padding:0;font-size:12.5px;line-height:1.55}
.doc table{border-collapse:collapse;margin:.6em 0;display:block;overflow-x:auto;max-width:100%}
.doc th,.doc td{border:1px solid ${color.border};padding:4px 10px}
.doc hr{border:0;border-top:1px solid ${color.border};margin:1em 0}
.doc>:first-child{margin-top:0}.doc>:last-child{margin-bottom:0}
.hljs-comment,.hljs-quote{color:#8b949e}.hljs-keyword,.hljs-selector-tag{color:#ff7b72}
.hljs-string,.hljs-attr,.hljs-template-tag{color:#a5d6ff}.hljs-number,.hljs-literal,.hljs-symbol,.hljs-bullet,.hljs-meta{color:#79c0ff}
.hljs-title,.hljs-function,.hljs-section,.hljs-name{color:#d2a8ff}.hljs-type,.hljs-class,.hljs-built_in{color:#ffa657}
`
