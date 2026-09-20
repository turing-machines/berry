import { documentOf } from "./dom.ts"

/** Puts words on the system clipboard and says whether they stand there. The Clipboard API is asked first; the desktop
 * shell grants its page one permission alone, the microphone, so `clipboard-sanitized-write` is refused there and the
 * promise rejects. The copy command then runs over a field that is never seen, inside the same gesture: it needs no
 * permission, only a person's act, which the menu's tap is. */
export const writeClipboard = async (text: string): Promise<boolean> => {
  try { await navigator.clipboard.writeText(text); return true } catch { /* Refused or absent: the command below. */ }
  const document = documentOf()
  if (document === undefined) return false
  const field = document.createElement("textarea")
  field.value = text
  field.setAttribute("readonly", "")
  field.setAttribute("aria-hidden", "true")
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none"
  const focused = document.activeElement
  // An open dialog holds the focus and takes it back from a field outside it, and the command would copy nothing: the
  // menu this is called from is such a dialog, so the field stands inside the topmost one.
  const dialogs = document.querySelectorAll('[aria-modal="true"]')
  const host = dialogs[dialogs.length - 1] ?? document.body
  host.appendChild(field)
  try {
    field.select()
    // The command answers true over a field that lost the focus and copies nothing (seen under a focus trap with the
    // field outside it), so its word is taken only while the field holds the focus.
    return document.activeElement === field && document.execCommand("copy")
  } catch { return false } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus()
  }
}
