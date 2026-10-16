import type {Part} from '../../../machine/ports/content.ts'
import type {Draft} from './conversation.ts'

/** What a person selected to comment on: text they marked, or an area of what they see. */
export type Selected = Readonly<{kind: 'text'; text: string}> | Readonly<{kind: 'image'; image: Blob}>

// Markdown's block quote, line by line, so the quoted text keeps its lines and
// their indentation; blank lines around the selection are not part of it.
export const quote = (text: string): string => text.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '').split(/\r?\n/)
  .map(line => line.trimEnd() ? '> ' + line.trimEnd() : '>').join('\n')

/** A comment on a selection is one ordinary user message: selected text is
 * quoted above the comment; a selected area is the comment's image attachment. */
export async function commentMessage(selected: Selected, comment: string, attach: (file: Blob, filename: string) => Promise<Part>): Promise<Draft> {
  const text = comment.trim()
  if (selected.kind === 'image') return {text, attachments: [await attach(selected.image, 'selection.png')]}
  return {text: [quote(selected.text), text].filter(Boolean).join('\n\n'), attachments: []}
}
