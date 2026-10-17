// JSON embedded in an HTML script element must remain data, including closing
// tags and line separators. This is neither canonical memory encoding nor HTML
// attribute escaping; the caller owns the document and its execution authority.
export function scriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

// Every document Berry draws scrolls with the same bars: the window itself,
// UI publications, diagrams and the frames around MCP Apps. Each document sets
// the bar colors and corner from the host style; a document's own scrollbar
// styles still win, since these selectors carry the least specificity.
export const scrollbars = '::-webkit-scrollbar{width:8px;height:8px}'
  + '::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:var(--berry-scrollbar-track,transparent)}'
  + '::-webkit-scrollbar-thumb{background:var(--berry-scrollbar-thumb,#8a8f99);border:2px solid var(--berry-scrollbar-track,transparent);border-radius:var(--berry-scrollbar-radius,8px)}'
  + '::-webkit-scrollbar-thumb:hover{background:var(--berry-scrollbar-hover,var(--berry-scrollbar-thumb,#5b6270))}'
  + '@supports not selector(::-webkit-scrollbar){:where(*){scrollbar-width:thin;scrollbar-color:var(--berry-scrollbar-thumb,auto) var(--berry-scrollbar-track,transparent)}}'
