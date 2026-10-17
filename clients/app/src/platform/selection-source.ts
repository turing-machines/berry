import type {Provenance} from '../../../../machine/ports/annotation.ts'
import {fileQuote, messageQuote, workspaceFile, type Machine} from '../annotation.ts'

// Where something marked, copied or dragged in this window came from. A
// workspace view names its resource in data-workspace and each file it shows by
// its path in data-source; a thread's view names the thread in data-thread-id
// and its messages by their identities in data-message-id.

// Fields hold their own text: marking or moving text in one is the field's own.
export const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

// The length of text within root before a point of it.
function offset(root: Node, container: Node, at: number): number {
  const before = document.createRange()
  before.setStart(root, 0); before.setEnd(container, at)
  return before.toString().length
}

/** Marked text: a passage of the workspace file a code view shows, by its
 * position in the file, or of a message of a thread. */
export function selectionProvenance(range: Range, machine: Machine | undefined): Provenance | undefined {
  const node = range.commonAncestorContainer, owner = node instanceof Element ? node : node.parentElement
  if (!machine || !owner) return undefined
  const code = owner.closest('[data-code-block][data-source]'), text = code?.querySelector('pre')
  const workspace = code?.closest('[data-workspace]')?.getAttribute('data-workspace')
  if (code && text && workspace && text.contains(range.startContainer) && text.contains(range.endContainer)) {
    // The file's text is the code itself, without the line numbers beside it.
    return [fileQuote(workspaceFile(machine, workspace, code.getAttribute('data-source')!), text.textContent ?? '',
      offset(text, range.startContainer, range.startOffset), offset(text, range.endContainer, range.endOffset))]
  }
  const row = owner.closest('[data-message-id]'), thread = row?.closest('[data-thread-id]')?.getAttribute('data-thread-id')
  if (!row || !thread || !row.contains(range.startContainer) || !row.contains(range.endContainer)) return undefined
  return [messageQuote(machine, thread, row.getAttribute('data-message-id')!, row.textContent ?? '',
    offset(row, range.startContainer, range.startOffset), offset(row, range.endContainer, range.endOffset))]
}

/** A picture shown in a workspace view of one of its files: that file. */
export function shownFile(element: Element | undefined, machine: Machine | undefined, mimeType?: string): Provenance | undefined {
  const shown = element?.closest('[data-source]'), workspace = shown?.closest('[data-workspace]')?.getAttribute('data-workspace')
  return machine && shown && workspace ? [workspaceFile(machine, workspace, shown.getAttribute('data-source')!, mimeType)] : undefined
}
