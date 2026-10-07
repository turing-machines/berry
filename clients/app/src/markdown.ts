import MarkdownIt from 'markdown-it'

// Prose is passive content. Published UI and retained media have their own
// admission paths; Markdown cannot create either through HTML or remote images.
export const markdown = new MarkdownIt({html: false, linkify: true, breaks: true, typographer: false})
export const proseLink = (value: string): string | undefined => {
  try {
    const url = new URL(value)
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined
  } catch {return undefined}
}
markdown.validateLink = value => proseLink(value) !== undefined

export type ProseNode = Readonly<{type: string; tag: string; content: string; info: string;
  attrs: Readonly<Record<string, string>>; children: readonly ProseNode[]; hidden: boolean; closed?: boolean}>

function nodes(tokens: readonly ReturnType<typeof markdown.parse>[number][], lines: readonly string[]): ProseNode[] {
  const result: ProseNode[] = [], stack: ProseNode[][] = [result]
  for (const token of tokens) {
    if (token.nesting === -1) {if (stack.length > 1) stack.pop(); continue}
    const children = token.children ? nodes(token.children, lines) : []
    const node = {type: token.type.replace(/_open$/, ''), tag: token.tag, content: token.content,
      info: token.info, attrs: Object.fromEntries((token.attrs ?? []).map(([key, value]) => [key, String(value)])), children, hidden: token.hidden,
      ...(token.type === 'fence' ? {closed: !!token.map && token.map[1] > token.map[0] + 1 && new RegExp(`(?:^|\\s)${token.markup[0]}{${token.markup.length},}\\s*$`).test(lines[token.map[1] - 1] ?? '')} : {})}
    stack.at(-1)!.push(node)
    if (token.nesting === 1) stack.push(children)
  }
  return result
}

export function parseProse(text: string): readonly ProseNode[] {
  // Avoid synchronous parser work on pathological giant replies. The complete
  // original remains selectable; no truncation or source rewriting occurs.
  if (text.length > 262144) return [{type: 'plain', tag: '', content: text, info: '', attrs: {}, children: [], hidden: false}]
  try {return nodes(markdown.parse(text, {}), text.split('\n'))}
  catch {return [{type: 'plain', tag: '', content: text, info: '', attrs: {}, children: [], hidden: false}]}
}
