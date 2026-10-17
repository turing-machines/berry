import type {Part} from '../../../machine/ports/content.ts'
import type {Draft} from './conversation.ts'
import type {Annotation} from './annotation.ts'

/** What a person selected to comment on: text they marked, or an area of what
 * they see, with where it came from when that is known. */
export type Selected = Readonly<{kind: 'text'; text: string; annotation?: Annotation}> | Readonly<{kind: 'image'; image: Blob; annotation?: Annotation}>

/** A comment on a selection is one ordinary user message: it replies to
 * selected text, as a reply drafted in the composer does; a selected area is
 * the comment's image attachment. */
export async function commentMessage(selected: Selected, comment: string, attach: (file: Blob, filename: string) => Promise<Part>): Promise<Draft> {
  const text = comment.trim(), known = selected.annotation && {annotation: selected.annotation}
  if (selected.kind === 'image') return {text, attachments: [{...await attach(selected.image, 'selection.png'), ...known}]}
  return {text, attachments: [], reply: {quote: selected.text, ...known}}
}
