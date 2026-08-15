/**
 * PANE MEMORY — the shell's native session restore for hosted attach
 * panes: the last http(s) address each pane stood at, keyed by the
 * PRODUCT's stable identity (`session.name`) and bound to one record
 * line (§5.13). The same law as the `persist:attach` partition's
 * cookies: native browsing state is the SHELL's own, the machine never
 * sees it, and losing it loses a convenience, never a fact.
 *
 * The line is the cleanup: remembering under a DIFFERENT line drops
 * every held address whole — a reset machine's panes must not wake on
 * a dead line's pages. The reader is charitable: garbage or a foreign
 * shape reads as empty. Pure — the fs lives in main.ts.
 */

export type PaneMemory = Readonly<{ line: string; urls: Readonly<{ [name: string]: string }> }>

export const EMPTY_PANE_MEMORY: PaneMemory = { line: "", urls: {} }

/** Only a real web address is worth waking on — the start page and
 * transient schemes (data:, about:, chrome-error:) have no memory. */
const rememberable = (url: string): boolean => /^https?:\/\//.test(url)

/** A runaway pane set must not grow the file without bound. */
const MAX_ENTRIES = 64

export const readPaneMemory = (text: string | null): PaneMemory => {
  if (text === null) return EMPTY_PANE_MEMORY
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return EMPTY_PANE_MEMORY
  }
  if (typeof parsed !== "object" || parsed === null || (parsed as { v?: unknown }).v !== 1) return EMPTY_PANE_MEMORY
  const held = parsed as { line?: unknown; urls?: unknown }
  if (typeof held.line !== "string" || typeof held.urls !== "object" || held.urls === null) return EMPTY_PANE_MEMORY
  const urls = Object.fromEntries(
    Object.entries(held.urls as { [name: string]: unknown }).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && rememberable(entry[1]),
    ),
  )
  return { line: held.line, urls }
}

export const writePaneMemory = (memory: PaneMemory): string => JSON.stringify({ v: 1, ...memory })

/** Remember where a pane stands. A DIFFERENT line drops everything
 * first — the machine was reset, and no held address belongs to the
 * new line; an unrememberable url changes nothing. */
export const rememberUrl = (memory: PaneMemory, line: string, name: string, url: string): PaneMemory => {
  if (!rememberable(url) || line === "" || name === "") return memory.line === line || line === "" ? memory : { line, urls: {} }
  const base = memory.line === line ? memory.urls : {}
  const urls = { ...base, [name]: url }
  const names = Object.keys(urls)
  if (names.length > MAX_ENTRIES) delete urls[names[0] as string]
  return { line, urls }
}

/** The address a fresh pane wakes on, or undefined for the start page.
 * Only the EXACT line answers — a stale line's memory is nobody's. */
export const recallUrl = (memory: PaneMemory, line: string, name: string): string | undefined =>
  line !== "" && memory.line === line ? memory.urls[name] : undefined
