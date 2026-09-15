export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

/** The one scrollbar of every document Glass frames: a screen the machine made, a browser guest, the PDF reader.
 * Only the WebKit pseudo-elements, so an author's own scrollbar styling still wins by cascade; the grip is the host's
 * token, spelled by whoever frames the document. */
export const framedScrollbarCss = (grip: string): string => [
  `::-webkit-scrollbar{width:10px;height:10px}`,
  `::-webkit-scrollbar-track{background:transparent}`,
  `::-webkit-scrollbar-thumb{background:${grip};border-radius:8px;border:3px solid transparent;background-clip:padding-box}`,
].join("")
