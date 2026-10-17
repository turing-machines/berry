import {fileText, quotedMessage, workspaceFile, type Annotation} from '../annotation.ts'

// Where something marked or dragged in this window came from. A view that shows
// a workspace file names it by its path in data-source; a conversation's
// messages name themselves by their identity.

/** Marked text: a passage of the workspace file a code view shows, by its
 * position in the file, or a message of the conversation. */
export function selectionAnnotation(range: Range): Annotation | undefined {
  const node = range.commonAncestorContainer, owner = node instanceof Element ? node : node.parentElement
  const code = owner?.closest('[data-code-block][data-source]'), text = code?.querySelector('pre')
  if (code && text?.contains(range.startContainer) && text.contains(range.endContainer)) {
    // The file's text is the code itself, without the line numbers beside it.
    const offset = (container: Node, at: number) => {
      const before = document.createRange()
      before.setStart(text, 0); before.setEnd(container, at)
      return before.toString().length
    }
    return fileText(code.getAttribute('data-source')!, text.textContent ?? '', offset(range.startContainer, range.startOffset), offset(range.endContainer, range.endOffset))
  }
  const message = owner?.closest('[data-message-id]')?.getAttribute('data-message-id')
  return message ? quotedMessage(message) : undefined
}

/** A picture shown in a view of a workspace file: that file. */
export function shownFile(element: Element | undefined, mimeType?: string): Annotation | undefined {
  const path = element?.closest('[data-source]')?.getAttribute('data-source')
  return path ? workspaceFile(path, mimeType) : undefined
}
