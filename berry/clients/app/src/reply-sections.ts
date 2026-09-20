import { markdownReader } from "../../../utils/markdown.ts"

/** The most bubbles a reply's breaks may make of it. A few sections read as a messenger's few messages; a long
 * sectioned document would shatter the feed, and on the phone every bubble of Berry's is a web view of its own
 * (prose-view.native.tsx), so past this count the reply is not split at all and stays one bubble, its breaks drawn
 * (2026-09-20). */
export const SECTION_CAP = 6

/** A line ends as the parser's own normalization ends it, so a token's line numbers index the source's lines. */
const NEWLINE = /\r\n?|\n/g
/** A mapping's first line: what makes a head fenced by `---` read as frontmatter, never as a section of its own. */
const YAML_KEY = /^[A-Za-z_][\w .-]*:(?:\s|$)/

/** A reply as the several messages its author wrote it as: the text between its thematic breaks of the top level
 * (`---`, `***`, `___`), a bubble each, the break itself not drawn. A rule of showing alone, the record holds one
 * output (2026-09-20). What is a break is the parser's word and never a line's look: the block rules the page is drawn
 * by give an `hr` token of level 0 for it, and none for a fenced or indented code block's line, a table's delimiter
 * row, a setext heading's underline, or a break inside a list item or a quote. A head fenced as YAML frontmatter stays
 * whole with what follows it, whichever way its closing fence parsed.
 *
 * The guarantee: the answer is either `[text]`, the text itself untouched (no break, one section, or more than
 * SECTION_CAP), or 2 to SECTION_CAP sections, each an exact slice of the source in the source's order, made of whole
 * lines less the blank lines at its edges and the white space at its end, so its first line keeps its indentation;
 * between two neighbours, before the first and after the last the source holds break lines and white space only. A
 * side with no words gives no section. A pure function of the text: the same text splits the same way on every
 * render. */
export const replySections = (text: string): readonly string[] => {
  const tokens: ReturnType<typeof markdownReader.parse> = []
  markdownReader.block.parse(text.replace(NEWLINE, "\n"), markdownReader, {}, tokens)
  const top = tokens.filter(token => token.level === 0)
  const starts = [0]
  for (const hit of text.matchAll(NEWLINE)) starts.push(hit.index + hit[0].length)
  const lineAt = (line: number): number => starts[line] ?? text.length
  const whole = new Set<unknown>()
  const head = top[0]
  if (head?.type === "hr" && head.map?.[0] === 0 && head.markup.startsWith("-") && YAML_KEY.test(text.slice(lineAt(1), lineAt(2)))) {
    // The closing fence is the next `---` of the top level, which parsed as a break, or as the underline of a setext
    // heading where the mapping's last line stood right over it.
    const close = top.slice(1).find(token => (token.type === "hr" || token.type === "heading_open") && token.markup.startsWith("-"))
    if (close !== undefined) { whole.add(head); whole.add(close) }
  }
  const sections: string[] = []
  let from = 0
  const take = (to: number): void => {
    const section = text.slice(from, to).replace(/^(?:[ \t]*(?:\r\n?|\n))+/, "").trimEnd()
    if (section !== "") sections.push(section)
  }
  for (const token of top) {
    if (token.type !== "hr" || token.map === null || whole.has(token)) continue
    take(lineAt(token.map[0]))
    from = lineAt(token.map[1])
  }
  take(text.length)
  return sections.length < 2 || sections.length > SECTION_CAP ? [text] : sections
}
