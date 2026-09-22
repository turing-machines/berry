import assert from "node:assert/strict"
import test from "node:test"
import { readCards, type CardSpec } from "../utils/cards.ts"
import { replyWords } from "../clients/app/src/message-parts.ts"
import { buildMarkdown, type MarkdownMedia } from "../clients/app/src/markdown.ts"
import { escapeHtml } from "../utils/html.ts"
import { replySections, SECTION_CAP } from "../clients/app/src/reply-sections.ts"

// The client's renderer without its syntax colouring: prose.ts imports highlight.js, whose types bring the DOM
// library into this program and break the machine's own type check.
const markdown = buildMarkdown(source => escapeHtml(source))
const renderMarkdown = (text: string, media?: MarkdownMedia): string => markdown.render(text, media)

/** Not split: the answer is the text itself, the same string, so the feed draws it as it always has. */
const whole = (text: string, why?: string): void => assert.deepEqual(replySections(text), [text], why)

test("a text without a break is one section, the text itself", () => {
  whole("The first ferry leaves at 7:40.")
  whole("# Ferries\n\nThe **first** leaves at 7:40.\n\n- Pier 1\n- Pier 2\n")
  whole("")
  whole("  \n")
})

test("top-level breaks make the sections, and the break is in none of them", () => {
  assert.deepEqual(replySections("The ferry leaves at 7:40.\n\n---\n\nThe bus meets it at the pier.\n\n---\n\nTickets are sold on board."),
    ["The ferry leaves at 7:40.", "The bus meets it at the pier.", "Tickets are sold on board."])
  assert.deepEqual(replySections("One\n\n***\n\nTwo\n\n___\n\nThree"), ["One", "Two", "Three"], "the three spellings of a break split alike")
  assert.deepEqual(replySections("One\n\n- - -\nTwo\n\n   * * *\nThree"), ["One", "Two", "Three"], "a break spelled with spaces, or indented up to three, is a break")
  assert.deepEqual(replySections("One\r\n\r\n---\r\n\r\nTwo\r\nlines\r\n"), ["One", "Two\r\nlines"], "the source's own line ends stay inside a section")
  assert.deepEqual(replySections("A list:\n- one\n- two\n---\nAfter"), ["A list:\n- one\n- two", "After"], "a break at the margin ends the list and is the top level's")
})

test("what only looks like a break never splits: the parser says what a break is", () => {
  whole("Run it:\n\n```sh\necho one\n---\necho two\n```\n\nDone.", "a fenced code block's line")
  whole("~~~\n---\n~~~", "a fence of tildes")
  whole("The file reads:\n\n    title\n    ---\n    body\n\nDone.", "an indented code block's line")
  whole("| Pier | Time |\n|---|---|\n| 1 | 7:40 |\n\nDone.", "a table's delimiter row")
  whole("Pier | Time\n--- | ---\n1 | 7:40", "a table's delimiter row without the outer pipes")
  whole("Timetable\n---\nThe ferry leaves at 7:40.", "a setext heading's underline")
  whole("Timetable\n===\nThe ferry leaves at 7:40.")
  whole("- The ferry\n\n  ---\n\n  leaves at 7:40.\n- The bus", "a break inside a list item")
  whole("> The ferry\n>\n> ---\n>\n> leaves at 7:40.", "a break inside a quote")
  whole("Before --- after, and a line of two:\n\n--\n\nDone.")
})

test("a head fenced as frontmatter stays whole with what follows, whichever way its closing fence parsed", () => {
  whole("---\ntitle: Ferries\n---\n\nThe ferry leaves at 7:40.", "the closing fence is a setext underline")
  whole("---\ntitle: Ferries\ntags:\n  - island\n  - pier\n---\n\nThe ferry leaves at 7:40.", "the closing fence parsed as a break after a list")
  whole("---\ntitle: Ferries\n\n---\nThe ferry leaves at 7:40.", "the closing fence parsed as a break after a blank line")
  assert.deepEqual(replySections("---\ntitle: Ferries\ntags:\n  - island\n---\n\nThe ferry leaves at 7:40.\n\n---\n\nThe bus meets it."),
    ["---\ntitle: Ferries\ntags:\n  - island\n---\n\nThe ferry leaves at 7:40.", "The bus meets it."], "a break after the head still splits, the head whole in the first section")
  assert.deepEqual(replySections("---\nThe ferry leaves at 7:40.\n\n---\n\nThe bus meets it."), ["The ferry leaves at 7:40.", "The bus meets it."],
    "a leading break over plain words is a break and no head")
})

test("a side with no words gives no section", () => {
  assert.deepEqual(replySections("---\n\nOne\n\n---\n\nTwo"), ["One", "Two"], "a break at the start")
  assert.deepEqual(replySections("One\n\n---\n\nTwo\n\n---\n"), ["One", "Two"], "a break at the end")
  assert.deepEqual(replySections("One\n\n---\n\n---\n  \n***\n\nTwo"), ["One", "Two"], "breaks in a row")
  whole("One\n\n---", "a break with words on one side only makes no second bubble, so nothing is split")
  whole("---\n\n***", "breaks alone")
})

test(`more than ${SECTION_CAP} sections are not split at all`, () => {
  const parts = (count: number): string[] => Array.from({ length: count }, (_, index) => `Part ${index + 1}.`)
  assert.equal(SECTION_CAP, 6)
  assert.deepEqual(replySections(parts(6).join("\n\n---\n\n")), parts(6))
  whole(parts(7).join("\n\n---\n\n"), "a sectioned document stays one bubble, its breaks drawn")
})

test("a section is an exact slice of the source, in order, with breaks and white space alone between them", () => {
  const tidy = "# One\n\nFirst *words*.\n\n---\n\n    indented code opens this one\n\nand words follow\n\n---\n\n- a\n- b"
  assert.deepEqual(replySections(tidy), ["# One\n\nFirst *words*.", "    indented code opens this one\n\nand words follow", "- a\n- b"], "a first line keeps its indentation")
  assert.equal(replySections(tidy).join("\n\n---\n\n"), tidy, "sections of a text with one `---` between blank lines at every seam join back to it, byte for byte")
  const ragged = "\n \n***\nOne  \n\n\n- - -\t\n___\r\n\r\n  Two\n```\n---\n```\n   \n***\n\n"
  const sections = replySections(ragged)
  assert.deepEqual(sections, ["One", "  Two\n```\n---\n```"])
  let at = 0
  const seams: string[] = []
  for (const section of sections) {
    const found = ragged.indexOf(section, at)
    assert.ok(found >= at, "every section is found in the source after the one before it")
    seams.push(ragged.slice(at, found))
    at = found + section.length
  }
  seams.push(ragged.slice(at))
  for (const [index, seam] of seams.entries()) assert.match(seam.replace(/\s/g, ""), index > 0 && index < seams.length - 1 ? /^[-*_]{3,}$/ : /^[-*_]*$/, JSON.stringify(seam))
})

test("the page draws a break exactly where a section ends: the reader's block rules are the drawing instance's", () => {
  const breaks = (html: string): number => html.split("<hr>").length - 1
  assert.equal(breaks(renderMarkdown("One\n\n---\n\nTwo\n\n***\n\nThree")), 2)
  for (const section of replySections("One\n\n---\n\nTwo\n\n***\n\nThree")) assert.equal(breaks(renderMarkdown(section)), 0)
  for (const text of ["```\n---\n```", "    ---", "| a | b |\n|---|---|\n| 1 | 2 |", "Title\n---\nwords"]) assert.equal(breaks(renderMarkdown(text)), 0, text)
})

test("cards are read inside a section, and a card's fence is never cut", () => {
  const card = '```card\n{"root":{"type":"chips","props":{"label":"Which pier?","options":["Pier 1","Pier 2"]}}}\n```'
  const text = `Two piers serve the island.\n\n---\n\nPick one:\n\n${card}\n\nThen I book it.\n\n---\n\n${card}`
  const sections = replySections(text)
  assert.deepEqual(sections, ["Two piers serve the island.", `Pick one:\n\n${card}\n\nThen I book it.`, card])
  const ask = (spec: CardSpec): string => String(spec.root.props["label"] ?? "")
  assert.deepEqual(sections.map(section => readCards(section).map(segment => segment.kind === "card" ? ask(segment.spec) : segment.text)),
    [["Two piers serve the island."], ["Pick one:", "Which pier?", "Then I book it."], ["Which pier?"]])
  // The sections hold the message's own cards, in order, and its own words: read whole, words on the two sides of a
  // break run into one segment, so the words are compared as words and not by where a segment ends.
  const whole = readCards(text.replaceAll("\n---\n", "\n")), parts = sections.flatMap(section => readCards(section))
  const cards = (segments: typeof whole) => segments.flatMap(segment => segment.kind === "card" ? [segment.spec] : [])
  const words = (segments: typeof whole) => segments.flatMap(segment => segment.kind === "words" ? [segment.text] : []).join(" ").replace(/\s+/g, " ").trim()
  assert.deepEqual(cards(parts), cards(whole), "the cards of the sections are the message's own, in order")
  assert.equal(words(parts), words(whole), "and so are its words")
})

test("a section's bubble copies that section: its Markdown source, a card's fence left out", () => {
  const card = '```card\n{"root":{"type":"chips","props":{"label":"Which pier?","options":["Pier 1","Pier 2"]}}}\n```'
  const sections = replySections(`The **first ferry** leaves at 7:40.\n\n---\n\n- [Timetable](https://ferries.example/timetable?pier=2)\n\n${card}\n\nTell me which.\n\n---\n\n${card}`)
  assert.deepEqual(sections.map(replyWords), ["The **first ferry** leaves at 7:40.", "- [Timetable](https://ferries.example/timetable?pier=2)\n\nTell me which.", undefined],
    "a section that is a card alone has no words, no bubble and no menu")
})

test("one media serves every section: a file resolves wherever it stands and is linked once", () => {
  const file = { address: "a".repeat(64), mediaType: "image/png", uri: "https://cloud.example/data?a" }
  const report = { address: "b".repeat(64), mediaType: "application/pdf", uri: "https://cloud.example/data?b" }
  const media = { resolve: (target: string) => target === "pier.png" ? file : target === "report.pdf" ? report : undefined, inline: new Set<string>(), linked: new Set<string>() }
  const html = replySections("See [the report](report.pdf).\n\n---\n\n![The pier](pier.png)\n\n---\n\nAgain: [the report](report.pdf).").map(section => renderMarkdown(section, media))
  assert.equal(html.length, 3)
  assert.match(html[1]!, new RegExp(`data-media="${file.address}"`), "an image in the second section resolves")
  assert.deepEqual([...media.inline], [file.address])
  assert.deepEqual([...media.linked], [report.address], "a file linked from two sections is one tile")
})
