import type {Part} from '../../../machine/ports/content.ts'
import type {Draft} from './conversation.ts'

/** What a person selected to comment on: text they marked, or an area of what they see. */
export type Selected = Readonly<{kind: 'text'; text: string}> | Readonly<{kind: 'image'; image: Blob}>

/** A comment on a selection is one ordinary user message: it replies to
 * selected text, as a reply drafted in the composer does; a selected area is
 * the comment's image attachment. */
export async function commentMessage(selected: Selected, comment: string, attach: (file: Blob, filename: string) => Promise<Part>): Promise<Draft> {
  const text = comment.trim()
  if (selected.kind === 'image') return {text, attachments: [await attach(selected.image, 'selection.png')]}
  return {text, attachments: [], reply: {quote: selected.text}}
}
