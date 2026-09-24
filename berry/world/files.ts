import type { Workspace } from "./workspace.ts"
import { encodeUtf8, decodeUtf8 } from "../utils/utf8.ts"
import { compareText } from "../utils/text.ts"
import { decodeJson, encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type Window } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { isPdf } from "../utils/media.ts"

/** A document's words as a reader found them: page by page, bounded, or nothing for what is not readable. */
export type DocumentText = Readonly<{ text: string; pages: number; truncated: boolean }>
/** Readers the composition hands the file tools; without one a document reads as its bytes. */
export type DocumentReaders = Readonly<{ pdf?(bytes: Uint8Array): Promise<DocumentText | undefined> }>

export type FileValue =
  | Readonly<{ kind: "file"; size: number; read(): Uint8Array | Promise<Uint8Array> }>
  | Readonly<{ kind: "directory"; entries: readonly Readonly<{ name: string; value: FileValue }>[] }>

/** One regular file as a survey sees it: its path as the workspace spells it, its size and its modification time. */
export type FileStat = Readonly<{ path: string; size: number; mtimeMs: number }>

/** The host filesystem boundary. Paths and mutable directory state stop here. A computer that can survey its
 * workspace lists its regular files within an entries bound, `partial` when the walk is incomplete, and stats one.
 * list names one directory's entries, never entering them; undefined when no directory stands at the path.
 * Consumers await completion: an in-memory observation may be immediate, external transport may suspend. */
export interface Files {
  read(path: string): FileValue | undefined | Promise<FileValue | undefined>
  write(path: string, value: FileValue): void | Promise<void>
  survey?(entries: number): Readonly<{ files: readonly FileStat[]; partial: boolean }> | Promise<Readonly<{ files: readonly FileStat[]; partial: boolean }>>
  stat?(path: string): FileStat | undefined | Promise<FileStat | undefined>
  list?(path: string): readonly string[] | undefined | Promise<readonly string[] | undefined>
}

export type FileLimits = Readonly<{
  bytes: number
  entries: number
  depth: number
}>

type DirectoryEntry = Readonly<{ name: string; kind: FileValue["kind"]; edge: number }>
type Edit =
  | Readonly<{ kind: "replace"; old: string; replacement: string; all: boolean; expect?: number }>
  | Readonly<{ kind: "insert"; after: number; replacement: string }>
type Change = Readonly<{ start: number; end: number; replacement: string; edit: number }>

const fileValue = (bytes: Uint8Array): FileValue => Object.freeze({ kind: "file", size: bytes.length, read: () => bytes.slice() })

const fileBytes = async (value: Extract<FileValue, { kind: "file" }>): Promise<Uint8Array> => {
  const bytes = await value.read()
  if (bytes.length !== value.size) throw new Error(`file changed while being observed: expected ${value.size} bytes, read ${bytes.length}`)
  return bytes
}

const pathArgument = (args: Readonly<Record<string, Json>>, name: string): string => {
  const path = args["path"]
  if (typeof path !== "string" || path === "") throw new Error(`${name}.path must be a non-empty string`)
  return path
}

const index = (edges: readonly Address[], address: Address): number => {
  const at = edges.findIndex((edge) => edge.equals(address))
  if (at < 0) throw new Error(`edge does not stand in canonical set: ${address}`)
  return at
}

const LISTING_ROAD = "To see what a directory holds, list it with exec using the attached shell; to read one file, use read_file."
/** Lines a read_file window shows when limit is not spelled. */
const READ_FILE_LINES = 200

/** The line window a read_file asked for; absent when the whole file was requested. One function: the tool's own
 * and the window folder's, so a replayed window is the window the model saw. */
export const readFileLines = (args: Json | undefined): Readonly<{ path: string; start: number; end?: number }> | undefined => {
  if (!isJsonObject(args) || typeof args["path"] !== "string") return undefined
  const start = args["start_line"]
  const end = args["end_line"]
  if (start === undefined && end === undefined) return undefined
  const first = typeof start === "number" ? start : 1
  // An end before the start can only mean a count of lines from the start (six of six such calls on 2026-09-09
  // asked for 25 to 100 lines from line 190 to 2780): readers are total where the intent is single.
  const last = typeof end !== "number" ? first + READ_FILE_LINES - 1 : end < first ? first + end - 1 : end
  return { path: args["path"], start: first, end: last }
}

/** The window read_file projects, from its arguments: the tool's and the window folder's. */
export const readFileWindow = (args: Json | undefined): Window | undefined => {
  if (!isJsonObject(args) || typeof args["path"] !== "string") return undefined
  const path = args["path"]
  const window = readFileLines(args)
  return { kind: "lines", start: window?.start ?? 1, ...(window?.end === undefined ? {} : { end: window.end }), name: path, continuation: (next, span) => `read_file {"path":${JSON.stringify(path)},"start_line":${next},"end_line":${next + span - 1}}` }
}

/** A file past a tool's byte limit: what it is, how big, the limit, and the road. */
const past = (what: string, size: number, name: string, limit: number, road: string): string => `${what} is ${size} bytes, past ${name}'s ${limit}-byte limit; ${road}`

/** Admission of a whole tree is decided before its first Block: a refused tree leaves no trace. act names the tool's
 * act on the tree ("import_directory copies every file under x into memory"); at is the entry being admitted. */
export const admit = (value: FileValue, limits: FileLimits, act: string, at: string, state = { bytes: 0, entries: 0 }, depth = 0): void => {
  if (depth > limits.depth) throw new Error(`${act} and the tree is deeper than ${limits.depth} levels at ${at}. ${LISTING_ROAD}`)
  if (value.kind === "file") {
    state.bytes += value.size
    if (state.bytes > limits.bytes) throw new Error(`${act} and its files exceed the ${limits.bytes}-byte limit at ${at}. ${LISTING_ROAD}`)
    return
  }
  const names = new Set<string>()
  for (const entry of value.entries) {
    if (entry.name === "" || entry.name === "." || entry.name === ".." || entry.name.includes("/") || entry.name.includes("\\") || entry.name.includes("\0")) throw new Error(`directory name is not one segment: ${entry.name}`)
    if (names.has(entry.name)) throw new Error(`directory contains duplicate name: ${entry.name}`)
    names.add(entry.name)
    state.entries += 1
    if (state.entries > limits.entries) throw new Error(`${act} and its entries exceed the limit of ${limits.entries} at ${at}/${entry.name}. ${LISTING_ROAD}`)
    admit(entry.value, limits, act, `${at}/${entry.name}`, state, depth + 1)
  }
}

/** A file as its bytes, a directory as its immutable graph: what import_directory returns and a published site stands on. */
export const manifest = async (value: FileValue, memory: Memory): Promise<Address> => {
  if (value.kind === "file") return memory.append(await fileBytes(value), [])
  const children: { name: string; kind: FileValue["kind"]; address: Address }[] = []
  for (const { name, value: child } of [...value.entries].sort((left, right) => compareText(left.name, right.name))) {
    children.push({ name, kind: child.kind, address: await manifest(child, memory) })
  }
  const edges = edgeSet(children.map(({ address }) => address))
  const entries: readonly DirectoryEntry[] = children.map(({ name, kind, address }) => Object.freeze({ name, kind, edge: index(edges, address) }))
  return memory.append(encodeJson({ entries }), edges)
}

const directoryEntries = (memory: Memory, address: Address, limits: FileLimits, state = { bytes: 0, entries: 0 }, depth = 0): FileValue => {
  if (depth > limits.depth) throw new Error(`directory exceeds depth limit ${limits.depth}`)
  const block = memory.get(address)
  if (block === undefined) throw new Error(`directory value does not stand: ${address}`)
  let held: Json = null
  try { held = decodeJson(block.data()) } catch { /* a Block that is not JSON is not a manifest */ }
  if (!isJsonObject(held) || Object.keys(held).length !== 1 || !Array.isArray(held["entries"])) throw new Error(depth === 0
    ? `export_directory.from must name a directory graph as import_directory returned it; ${reference(address)} is not one (${block.data().length} bytes, ${block.edges.length} edges)`
    : `directory value is not a manifest: ${address}`)
  const used = new Set<number>()
  let prior: string | undefined
  const entries = held["entries"].map((value): Readonly<{ name: string; value: FileValue }> => {
    if (!isJsonObject(value) || Object.keys(value).some((key) => !["name", "kind", "edge"].includes(key)) || Object.keys(value).length !== 3) throw new Error("directory entry is not canonical")
    const name = value["name"]
    const kind = value["kind"]
    const edge = value["edge"]
    if (typeof name !== "string" || name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) throw new Error("directory entry name is not one segment")
    if (prior !== undefined && compareText(prior, name) >= 0) throw new Error("directory entries are not uniquely sorted")
    prior = name
    if (kind !== "file" && kind !== "directory") throw new Error(`directory entry ${name} has invalid kind`)
    if (!Number.isSafeInteger(edge) || (edge as number) < 0 || (edge as number) >= block.edges.length) throw new Error(`directory entry ${name} has invalid edge`)
    used.add(edge as number)
    state.entries += 1
    if (state.entries > limits.entries) throw new Error(`directory exceeds entry limit ${limits.entries}`)
    const child = block.edges[edge as number] as Address
    if (kind === "directory") return Object.freeze({ name, value: directoryEntries(memory, child, limits, state, depth + 1) })
    const file = memory.get(child)
    if (file === undefined) throw new Error(`file value does not stand: ${child}`)
    const bytes = file.data()
    state.bytes += bytes.length
    if (state.bytes > limits.bytes) throw new Error(`files exceed byte limit ${limits.bytes}`)
    return Object.freeze({ name, value: fileValue(bytes) })
  })
  if (used.size !== block.edges.length) throw new Error("directory manifest has an unused edge")
  return Object.freeze({ kind: "directory", entries: Object.freeze(entries) })
}

const EDIT_SHAPES = "an edit is {old, new, all?, expect?} to replace text, or {after, new} to insert after a line"

const editArguments = (value: Json | undefined): readonly Edit[] => {
  // Readers are total: one edit written as one object is the list of one edit, since from still pins the standing content.
  const list = isJsonObject(value) ? [value] : value
  if (!Array.isArray(list) || list.length === 0) throw new Error(`edit_file.edits must be a non-empty array; ${EDIT_SHAPES}`)
  return Object.freeze(list.map((given, at): Edit => {
    if (!isJsonObject(given)) throw new Error(`edit_file edit ${at + 1} must be an object; ${EDIT_SHAPES}`)
    // The charitable read: a string where the site count is declared is the old text under another name
    const held: Record<string, Json> = { ...given }
    if (typeof held["expect"] === "string" && held["old"] === undefined) {
      held["old"] = held["expect"]
      delete held["expect"]
    }
    // The empty field is absent: a schema key filled with nothing names no operand; only new may be empty, the deletion
    for (const key of ["old", "after", "expect", "all"]) if (held[key] === "" || held[key] === null) delete held[key]
    const unknown = Object.keys(held).find((key) => !["old", "new", "all", "expect", "after"].includes(key))
    if (unknown !== undefined) throw new Error(`edit_file edit ${at + 1} has unknown field ${unknown}; ${EDIT_SHAPES}`)
    const replacement = held["new"]
    if (typeof replacement !== "string") throw new Error(`edit_file edit ${at + 1}.new must be a string; ${EDIT_SHAPES}`)
    if (held["after"] !== undefined) {
      // An insertion is one site, so a count of one is its own: expect 1 beside after says what the insertion is
      // (d8c19e5d 2026-09-21 04:30: {after, new, expect} refused as a mix of shapes, and the 9 KB call retyped).
      if (held["expect"] === 1) delete held["expect"]
      const named = Object.keys(held).filter((key) => !["new", "after"].includes(key) && !(key === "all" && held[key] === false))
      if (named.length > 0) throw new Error(`edit_file edit ${at + 1} mixes the two shapes: a replacement is {old, new}, an insertion is {after, new}; give one of them (received after with ${named.join(", ")})`)
      if (!Number.isSafeInteger(held["after"]) || (held["after"] as number) < 0) throw new Error(`edit_file edit ${at + 1}.after must be a non-negative integer: the number of the line the insertion follows, 0 for the top; to place text after a passage, replace the passage with itself and the text (install-windows-3.11 2026-09-10: a text given as after, refused without this road, and the file rewritten whole)`)
      if (replacement === "") throw new Error(`edit_file edit ${at + 1}.new must not be empty for insertion`)
      return Object.freeze({ kind: "insert", after: held["after"] as number, replacement })
    }
    const old = held["old"]
    if (typeof old !== "string" || old === "") throw new Error(`edit_file edit ${at + 1}.old must be a non-empty string; ${EDIT_SHAPES}`)
    const all = held["all"] ?? false
    if (typeof all !== "boolean") throw new Error(`edit_file edit ${at + 1}.all must be boolean`)
    const expect = held["expect"]
    if (expect !== undefined && (!Number.isSafeInteger(expect) || (expect as number) <= 0)) throw new Error(`edit_file edit ${at + 1}.expect must be a positive integer: the number of sites old names, never a line number`)
    return Object.freeze({ kind: "replace", old, replacement, all, ...(expect === undefined ? {} : { expect: expect as number }) })
  }))
}

/** The lines a text holds: a trailing newline ends the last line rather than opening an empty one. */
const lineCount = (text: string): number => text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0)

const insertionOffset = (text: string, after: number, label: string): number => {
  if (after === 0) return 0
  let line = 0
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === "\n" && ++line === after) return at + 1
  }
  const lines = lineCount(text)
  if (after === lines) return text.length
  throw new Error(`${label}.after ${after} is past the last line ${lines}`)
}

/** The anchor ladder: an edit's old text is found exactly, then with line endings normalized, then line by line
 * with trailing whitespace ignored, then with every line's indentation ignored (the replacement re-indented to the
 * file's own), then with typographic quotes, dashes and spaces read as their ASCII kin, and never further: no
 * edit-distance guess, no model repair. An absent old whose new already stands once is an edit already made. */
type MatchPass = "trailing whitespace" | "indentation" | "punctuation"
const PASSES: readonly MatchPass[] = ["trailing whitespace", "indentation", "punctuation"]

const asciiKin = (text: string): string => text
  .replace(/[‐-―−]/g, "-")
  .replace(/[‘-‛]/g, "'")
  .replace(/[“-‟]/g, '"')
  .replace(/[  -​ 　]/g, " ")

const lineForm = (line: string, pass: MatchPass): string =>
  pass === "trailing whitespace" ? line.replace(/\s+$/, "") : pass === "indentation" ? line.trim() : asciiKin(line).trim()

const indentOf = (line: string): string => /^[ \t]*/.exec(line)?.[0] ?? ""

/** The replacement re-based onto the file's indentation: the delta between the file's first matched line and old's first line, applied to every replacement line. */
const reindent = (replacement: string, fileIndent: string, oldIndent: string): string => {
  if (fileIndent === oldIndent) return replacement
  return replacement.split("\n").map((line, at, lines) => {
    if (line === "" && at === lines.length - 1) return line
    if (line.startsWith(oldIndent)) return fileIndent + line.slice(oldIndent.length)
    const own = indentOf(line)
    return fileIndent.length >= oldIndent.length ? fileIndent.slice(0, fileIndent.length - oldIndent.length) + line : line.slice(Math.min(own.length, oldIndent.length - fileIndent.length))
  }).join("\n")
}

/** The share of old's character bigrams a window of the file holds: containment, deterministic, no threshold tuning. */
const similarity = (left: string, right: string): number => {
  const bigrams = (text: string): Map<string, number> => {
    const out = new Map<string, number>()
    for (let at = 0; at + 1 < text.length; at += 1) out.set(text.slice(at, at + 2), (out.get(text.slice(at, at + 2)) ?? 0) + 1)
    return out
  }
  const a = bigrams(left)
  const b = bigrams(right)
  if (a.size === 0 && b.size === 0) return left === right ? 1 : 0
  let shared = 0
  let total = 0
  for (const [key, count] of a) {
    shared += Math.min(count, b.get(key) ?? 0)
    total += count
  }
  return total === 0 ? 0 : shared / total
}

const lineAt = (text: string, offset: number): number => {
  let line = 1
  for (let at = text.indexOf("\n"); at >= 0 && at < offset; at = text.indexOf("\n", at + 1)) line += 1
  return line
}

const offsetsOf = (text: string, value: string): number[] => {
  const offsets: number[] = []
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) offsets.push(at)
  return offsets
}

const lineStarts = (lines: readonly string[]): number[] => {
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.length + 1
  }
  return starts
}

type Site = Readonly<{ start: number; end: number; replacement: string }>

/** Line-by-line sites under one pass: every old line equals its file line under the pass's form. */
const lineSites = (text: string, lines: readonly string[], edit: Extract<Edit, { kind: "replace" }>, pass: MatchPass): Site[] => {
  const wanted = edit.old.replace(/\r\n?/g, "\n").split("\n")
  const trailing = wanted.length > 1 && wanted[wanted.length - 1] === ""
  if (trailing) wanted.pop()
  if (wanted.length === 0 || wanted.length > 200) return []
  const forms = wanted.map((line) => lineForm(line, pass))
  if (forms.every((line) => line === "")) return []
  const starts = lineStarts(lines)
  const sites: Site[] = []
  for (let at = 0; at + wanted.length <= lines.length; at += 1) {
    if (forms.some((form, k) => lineForm(lines[at + k] as string, pass) !== form)) continue
    const lastLine = lines[at + wanted.length - 1] as string
    const lastStart = starts[at + wanted.length - 1] as number
    const end = trailing && lastStart + lastLine.length < text.length ? lastStart + lastLine.length + 1 : lastStart + lastLine.length
    const replacement = pass === "trailing whitespace" ? edit.replacement : reindent(edit.replacement, indentOf(lines[at] as string), indentOf(wanted[0] as string))
    sites.push({ start: starts[at] as number, end, replacement })
    at += wanted.length - 1
  }
  return sites
}

const clip = (line: string, around: number, width = 160): string => {
  const start = Math.max(0, around - Math.floor(width / 2))
  const end = Math.min(line.length, start + width)
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`
}

const FRAGMENT_TEXT = 512 * 1024

/** A single-line old, whatever its length, against every window of its length within the line that holds most of it:
 * the closest fragment, its line and column, and the exact place it parts from old. The line is found by containment
 * of old's bigrams, cheap over every line; the alignment slides within that line alone, so a 600-character old costs
 * the line's length and not the file's (overfull-hbox 2026-09-10: a 614-character old, a mid-line substring one
 * character off, fell to the line comparison and the refusal named two unrelated line heads). Bigram containment
 * over whole lines would call any fragment 99% present in a paragraph-long line, so it never decides the place. */
const closestFragment = (text: string, lines: readonly string[], old: string): string | undefined => {
  if (old.includes("\n") || old.length < 4 || text.length > FRAGMENT_TEXT) return undefined
  const target = old.trim()
  const starts = lineStarts(lines)
  let held = { score: 0, line: 0 }
  lines.forEach((line, index) => { const score = line.length >= target.length / 2 ? similarity(target, line) : 0; if (score > held.score) held = { score, line: index } })
  if (held.score < 0.6) return undefined
  const within = lines[held.line]!
  const base = starts[held.line] ?? 0
  let best = { score: 0, at: base }
  for (let at = 0; at + Math.min(target.length, within.length) <= within.length; at += 1) {
    const score = similarity(target, within.slice(at, at + target.length))
    if (score > best.score) best = { score, at: base + at }
  }
  if (best.score < 0.6) return undefined
  // align on the words that do agree: the start with the longest shared prefix near the best window, the end with the longest shared suffix
  let start = best.at
  let prefix = -1
  for (let at = Math.max(0, best.at - target.length); at <= Math.min(text.length - 1, best.at + target.length); at += 1) {
    let shared = 0
    while (shared < target.length && at + shared < text.length && target[shared] === text[at + shared]) shared += 1
    if (shared > prefix) { prefix = shared; start = at }
  }
  let end = Math.min(text.length, start + target.length)
  let suffix = -1
  for (let at = start + 1; at <= Math.min(text.length, start + 2 * target.length); at += 1) {
    let shared = 0
    while (shared < target.length && at - 1 - shared >= start && target[target.length - 1 - shared] === text[at - 1 - shared]) shared += 1
    if (shared > suffix) { suffix = shared; end = at }
  }
  const fragment = text.slice(start, end)
  suffix = Math.min(suffix, target.length - prefix, fragment.length - prefix)
  const line = lineAt(text, start)
  const lineStart = lineStarts(lines)[line - 1] ?? 0
  const column = start - lineStart + 1
  const oldPart = target.slice(prefix, target.length - suffix)
  const filePart = fragment.slice(prefix, fragment.length - suffix)
  const parting = oldPart === "" && filePart === "" ? "" : oldPart === "" ? ` (the file has ${JSON.stringify(filePart)} where old has nothing)` : filePart === "" ? ` (old has ${JSON.stringify(oldPart)} where the file has nothing)` : ` (old says ${JSON.stringify(oldPart)} where the file says ${JSON.stringify(filePart)})`
  return `old text does not occur; the closest text is at line ${line}, column ${column}: ${JSON.stringify(fragment)}${parting}; copy the file's text exactly`
}

/** Lines from through to, 1-based, each with its number; a long line is clipped. */
const quoteLines = (lines: readonly string[], from: number, to: number): string =>
  lines.slice(from - 1, to).map((line, k) => `${from + k}\t${line.length > 240 ? clip(line, 0, 240) : line}`).join("\n")

/** Why an old text is absent, with the mending act: the closest fragment or the closest lines the file does hold,
 * and where nothing is close, the file's name and length and the road back to its text. */
const absence = (lines: readonly string[], old: string, text: string, path: string): string => {
  const fragment = closestFragment(text, lines, old)
  if (fragment !== undefined) return fragment
  const nowhere = `old text does not occur in ${path} as it stands (${lineCount(text)} lines); read_file the region and copy old from what it shows`
  const wanted = old.split("\n").map((line) => line.trim()).filter((line, at, held) => !(line === "" && (at === 0 || at === held.length - 1)))
  if (wanted.length === 0 || wanted.length > 40) return nowhere
  const target = wanted.join("\n")
  let best = { score: 0, at: 0 }
  for (let at = 0; at + wanted.length <= lines.length; at += 1) {
    const score = similarity(target, lines.slice(at, at + wanted.length).map((line) => line.trim()).join("\n"))
    if (score > best.score) best = { score, at }
  }
  if (best.score < 0.5) return nowhere
  const from = best.at + 1
  const to = best.at + wanted.length
  // the parting line: the first line where old and the file differ, both spellings quoted, so a one-character
  // slip (won\'t for won't, build-pov-ray 2026-09-08) is read from the refusal and not hunted for.
  const parting = wanted.findIndex((line, k) => line !== (lines[best.at + k] ?? "").trim())
  const part = parting < 0 ? "" : `; they part first at line ${from + parting}: the file has "${clip((lines[best.at + parting] ?? "").trim(), 0, 160)}", old has "${clip(wanted[parting]!, 0, 160)}"`
  // The block rides verbatim as the JSON string old takes, whole lines unclipped with their own whitespace, so the
  // next call pastes it: numbered and clipped lines were retyped, and the edit refused again or read with cat -A
  // (d8c19e5d 2026-09-21 04:30–04:31: an 8.5 KB call refused at 97% was retyped, then sed -n '450,465p' | cat -A).
  return `old text does not occur; the closest lines are ${from === to ? `line ${from}` : `lines ${from}-${to}`} (they hold ${Math.min(99, Math.round(best.score * 100))}% of old's text)${part}; the file's text there, exactly, to copy as old: ${JSON.stringify(lines.slice(best.at, best.at + wanted.length).join("\n"))}`
}

const locate = (text: string, lines: readonly string[], edit: Extract<Edit, { kind: "replace" }>, at: number, path: string): Site[] => {
  const label = `edit_file edit ${at + 1}`
  let sites: Site[] = offsetsOf(text, edit.old).map((start) => ({ start, end: start + edit.old.length, replacement: edit.replacement }))
  if (sites.length === 0 && edit.old.includes("\r")) {
    const old = edit.old.replace(/\r\n?/g, "\n")
    sites = offsetsOf(text, old).map((start) => ({ start, end: start + old.length, replacement: edit.replacement }))
  }
  for (const pass of PASSES) {
    if (sites.length > 0) break
    sites = lineSites(text, lines, edit, pass)
  }
  if (sites.length === 0) {
    // The standing edit: the new text already stands once where the old is absent; the edit was made
    if (edit.replacement.trim() !== "" && offsetsOf(text, edit.replacement).length === 1) return []
    throw new Error(`${label}: ${absence(lines, edit.old, text, path)}`)
  }
  if (edit.expect !== undefined && sites.length !== edit.expect) throw new Error(`${label} expected ${edit.expect} matches, found ${sites.length} at lines ${sites.slice(0, 10).map((site) => lineAt(text, site.start)).join(", ")}`)
  if (!edit.all && sites.length !== 1) {
    const shown = sites.slice(0, 6).map((site) => { const line = lineAt(text, site.start); return `${line}\t${lines[line - 1] ?? ""}` }).join("\n")
    throw new Error(`${label}: old text occurs ${sites.length} times at lines ${sites.slice(0, 10).map((site) => lineAt(text, site.start)).join(", ")}:\n${shown}\nextend old with a neighbouring line to name one site, or set all true to change every site`)
  }
  return sites
}

/** The edited text and, for the receipt, each change as it now stands: its lines quoted with their numbers. */
const applyEdits = (text: string, edits: readonly Edit[], path: string): Readonly<{ text: string; changed: readonly string[] }> => {
  const lines = text.split("\n")
  const changes: Change[] = []
  edits.forEach((edit, at) => {
    if (edit.kind === "insert") {
      const start = insertionOffset(text, edit.after, `edit_file edit ${at + 1}`)
      changes.push({ start, end: start, replacement: edit.replacement, edit: at })
      return
    }
    for (const site of locate(text, lines, edit, at, path)) changes.push({ start: site.start, end: site.end, replacement: site.replacement, edit: at })
  })
  changes.sort((left, right) => left.start - right.start || left.end - right.end)
  for (let at = 1; at < changes.length; at += 1) {
    const prior = changes[at - 1] as Change
    const current = changes[at] as Change
    if (current.start < prior.end || (current.start === prior.start && current.end === current.start && prior.end === prior.start)) {
      const span = (change: Change): string => `${lineAt(text, change.start)}-${lineAt(text, Math.max(change.start, change.end - 1))}`
      throw new Error(`edit_file edits ${prior.edit + 1} and ${current.edit + 1} overlap at line ${lineAt(text, current.start)} in ${path} (original lines ${span(prior)} and ${span(current)}). All edits address the same original file, not the result of earlier edits; nothing was written. Combine overlapping changes into one replacement, or send separate calls using the file address returned by the preceding edit as from.`)
    }
  }
  let result = text
  for (const change of [...changes].reverse()) result = result.slice(0, change.start) + change.replacement + result.slice(change.end)
  const resultLines = result.split("\n")
  let shift = 0
  const changed = changes.map((change) => {
    const start = change.start + shift
    shift += change.replacement.length - (change.end - change.start)
    return quoteLines(resultLines, lineAt(result, start), lineAt(result, Math.max(start, start + change.replacement.length - 1)))
  })
  return { text: result, changed }
}

const fileTool = (definition: ToolDefinition, execute: Tool["execute"], window?: Tool["window"]): Tool => Object.freeze({ definition, execute, ...(window === undefined ? {} : { window }) })

const NEAREST_NAMED = 12
/** A refusal for an absent path names what stands nearest to it, as edit_file quotes the closest lines: the entries
 * of its directory, those sharing its name's beginning first, so the retry is a copy of a name that stands. The
 * directory is listed, never read: a read is the whole tree, and the absence was refused for an unrelated entry
 * beneath it (dev tape 2026-09-23 06:39:54: read_file picture.jpeg answered "filesystem value is a symbolic link:
 * ./venv/bin/python3.11", and the next generation searched the web for a connectivity check). What the listing
 * meets is said after the absence, never in its place. */
export const absent = async (files: Files, path: string): Promise<string> => {
  const cut = path.lastIndexOf("/")
  const directory = cut > 0 ? path.slice(0, cut) : cut === 0 ? "/" : "."
  const stood = `filesystem value does not stand: ${path}`
  if (files.list === undefined) return stood
  let listed: readonly string[] | undefined
  try { listed = await files.list(directory) } catch (error) { return `${stood}; ${directory} could not be listed: ${error instanceof Error ? error.message : String(error)}` }
  if (listed === undefined) return (await files.stat?.(directory)) === undefined ? `${stood}; its directory ${directory} does not stand either` : `${stood}; ${directory} is a file`
  const wanted = path.slice(cut + 1)
  const shared = (name: string): number => { let n = 0; while (n < name.length && n < wanted.length && name[n] === wanted[n]) n += 1; return n }
  const names = [...listed].sort((left, right) => shared(right) - shared(left) || compareText(left, right))
  if (names.length === 0) return `${stood}; ${directory} is empty`
  return `${stood}; ${directory} holds ${names.slice(0, NEAREST_NAMED).join(", ")}${names.length > NEAREST_NAMED ? ` and ${names.length - NEAREST_NAMED} more` : ""}`
}

/** An optional reference field the model sent empty or null is absent: a placeholder is not a value. */
const withoutPlaceholders = (args: Readonly<Record<string, Json>>, fields: readonly string[]): Readonly<Record<string, Json>> =>
  Object.fromEntries(Object.entries(args).filter(([key, value]) => !(fields.includes(key) && (value === null || value === ""))))

export class FileTools {
  readonly tools: readonly Tool[]
  readonly #files: Files
  readonly #limits: FileLimits
  readonly #workspace: Workspace | undefined
  readonly #readers: DocumentReaders
  /** The author's own content needs no standing proof: per path, the content this tool last put there, by write_file
   * or edit_file, in this process's life; a path standing with exactly that content was seen, and write_file
   * replaces it without replace. */
  readonly #written = new Map<string, Address>()
  #tail: Promise<unknown> = Promise.resolve()
  #pending = 0

  constructor(files: Files, limits: FileLimits, workspace?: Workspace, readers: DocumentReaders = {}) {
    this.#workspace = workspace
    this.#readers = readers
    for (const [name, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} limit must be a positive integer`)
    this.#files = files
    this.#limits = Object.freeze({ ...limits })
    // Suspending an observation must not let two edits overwrite the same prior value.
    // One tool set owns its order; another machine has an independent queue.
    this.tools = Object.freeze([this.#readFile(), this.#writeFile(), this.#editFile(), this.#importDirectory(), this.#exportDirectory()].map(tool =>
      fileTool(tool.definition, async (memory, invocation, signal) => {
        signal?.throwIfAborted()
        if (this.#pending >= 64) throw new Error("File operation queue exceeded")
        this.#pending++
        const result = this.#tail.then(() => { signal?.throwIfAborted(); return tool.execute(memory, invocation, signal) })
        this.#tail = result.then(() => {}, () => {}).finally(() => { this.#pending-- })
        return result
      }, tool.window)))
  }

  #readFile(): Tool {
    const name = "read_file"
    const definition: ToolDefinition = {
      name,
      description: "Read one workspace file into immutable graph memory. Text and binary results name the exact whole file. With the composed PDF reader, the result is extracted text whose header links the exact original PDF: use that source reference to copy or publish the PDF. start_line and end_line are 1-based inclusive lines of the returned text; end_line defaults to 200 lines from start_line. Windows include the next range. Images reach image-capable models as pictures; other models receive type and size.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" }, start_line: { type: "integer", minimum: 1 }, end_line: { type: "integer", minimum: 1 } } },
    }
    const lineWindow = readFileLines
    return fileTool(definition,
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, definition)
        exactArguments(args, ["path"], ["start_line", "end_line"])
        const path = pathArgument(args, name)
        for (const field of ["start_line", "end_line"] as const) if (args[field] !== undefined && (!Number.isSafeInteger(args[field]) || (args[field] as number) < 1)) throw new Error(`${name}.${field} must be a positive integer: a line number, 1-based`)
        const value = await this.#files.read(path)
        if (value === undefined) throw new Error(await absent(this.#files, path))
        if (value.kind !== "file") throw new Error(`${name} reads one file and ${path} is a directory. ${LISTING_ROAD}`)
        if (value.size > this.#limits.bytes) throw new Error(past(path, value.size, name, this.#limits.bytes, "read a part of it with exec using the attached shell"))
        const bytes = await fileBytes(value)
        const window = lineWindow(args)
        if (window !== undefined && window.start > 1) {
          let total: number | undefined
          try { const text = decodeUtf8(bytes); total = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0) } catch { total = undefined }
          if (total !== undefined && window.start > total) throw new Error(`${name}.start_line ${window.start} is past the end of ${path} (${total} lines); start_line is a line number, at most ${total}`)
        }
        const exact = memory.append(bytes, [])
        await this.#workspace?.saw(path, exact)
        // A document reads as its words, whatever model stands behind the machine; the exact bytes stay at their own
        // address for write_file and for tools that want them. Pages the reader cannot read stay unread, never an error.
        if (this.#readers.pdf !== undefined && isPdf(bytes)) {
          const document = await this.#readers.pdf(bytes)
          if (document !== undefined) {
            const header = `[${path}: PDF text, ${document.pages} page${document.pages === 1 ? "" : "s"}, ${bytes.length} bytes; the exact file stands at ${reference(exact)}${document.truncated ? "; the text was cut at the reader's bound" : ""}]`
            return memory.append(encodeUtf8(`${header}\n\n${document.text}`), [exact])
          }
        }
        return exact
      },
      readFileWindow)
  }

  #writeFile(): Tool {
    const name = "write_file"
    const definition: ToolDefinition = {
      name,
      description: "Create one workspace file with exact bytes. The body rides in the JSON argument: complete UTF-8 text as the text string, or a visible sha256: Block reference as from, never as a bare argument; from writes that entire Block as its bytes stand, however much of it was shown, so a loaded or returned value needs no copying through text; a value kept through store is JSON text, a string with its quotes, so words meant as file content ride as text. A file longer than a few thousand lines is written in parts, the head here and the rest with edit_file after its last line, since one call whose argument runs past the generation's output limit is lost whole. A file that already stands is changed with edit_file at the cost of the changed lines, or replaced whole: when its standing bytes have been seen (read_file returned them, this tool or edit_file put them there, or a line's survey took them in) the write replaces them and the receipt names them at replaced (file is the Block's address in the record, the hash of the framed bytes, never sha256sum of the file); otherwise pass replace: the visible sha256: reference of its standing content, as returned by read_file or named as file by a write_file or edit_file receipt. replace is the compare value: a different current value is refused. A file standing with the content the last write_file or edit_file of this run put there needs no replace: what stands was seen. The receipt is {file: the written Block's reference, the compare value for a later edit_file or replace; path; bytes; outcome: created, replaced, or stood when the same content already stood and nothing was written}.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" }, text: { type: "string" }, from: { type: "string", pattern: REFERENCE_PATTERN }, replace: { type: "string", pattern: REFERENCE_PATTERN, description: "The standing content this write replaces whole: the sha256: reference read_file returned for this path, or the file field of the write_file or edit_file receipt that last wrote it. Omit when the file does not exist yet." } } },
    }
    return fileTool(definition,
      async (memory, invocation) => {
        let args = withoutPlaceholders(argumentObject(memory, invocation.argument, definition), ["from", "replace"])
        exactArguments(args, ["path"], ["text", "from", "replace"])
        const path = pathArgument(args, name)
        // The standing file: write_file creates. A file that stands is replaced only by naming its standing content,
        // the compare value edit_file takes, so nothing is overwritten unseen and a whole rewrite is an explicit act
        // rather than the habit of the cheapest call; the author's own content, the last this tool put there, is
        // already seen. Writing the standing content again is the replay, not a change.
        const current = await this.#files.read(path)
        if (current !== undefined && current.kind !== "file") throw new Error(`${name} writes one file and ${path} is a directory; name a file under it`)
        if (current !== undefined && current.size > this.#limits.bytes) throw new Error(past(path, current.size, name, this.#limits.bytes, "change it with exec using the attached shell"))
        const standing = current === undefined ? undefined : memory.append(await fileBytes(current), [])
        // The standing content is seen when this tool put it there, when read_file returned it, or when a line's
        // survey absorbed it: its bytes stand in the record and the replaced receipt names them, so nothing is lost
        // unseen (29 refusals over rounds h to j, each a generation, for files the model had read or made).
        const own = standing !== undefined && (this.#written.get(path)?.equals(standing) === true || (await this.#workspace?.seen(path))?.equals(standing) === true)
        // A refusal that names a repair carries the literal repair: the standing content's reference, to copy.
        const proof = standing === undefined || own ? "" : `, replace: "${reference(standing)}"`
        // from beside text named the standing content in seven of seven such calls: it is the pin replace takes, not
        // a second source; read so when it names what stands, refused as the ambiguity it is otherwise.
        if (typeof args["text"] === "string" && typeof args["from"] === "string" && standing !== undefined && argumentEdge(memory, invocation.argument, args["from"], `${name}.from`).equals(standing)) {
          const { from: pin, ...rest } = args
          args = { ...rest, replace: args["replace"] ?? pin }
        }
        if ((args["text"] === undefined) === (args["from"] === undefined)) throw new Error(`${name} takes exactly one of text and from: {path, text${proof}} writes text, {path, from${proof}} copies a Block${proof === "" ? "" : `; ${path} already stands (${current!.size} bytes) and replace names its standing content`}`)
        let source: Address
        if (typeof args["text"] === "string") source = memory.append(encodeUtf8(args["text"]), [])
        else if (args["text"] !== undefined) throw new Error(`${name}.text must be a string`)
        else {
          const held = argumentEdge(memory, invocation.argument, args["from"], `${name}.from`)
          const block = memory.get(held)
          if (block === undefined) throw new Error(`${name}.from does not stand: ${held}`)
          // from names content: a write receipt names its file, a call argument carries its text; neither is the
          // bytes to place (adaptive-rejection-sampler round c: a file that began with its own argument's JSON).
          const named = ((): Json | undefined => { try { return decodeJson(block.data()) } catch { return undefined } })()
          if (isJsonObject(named)) {
            if (typeof named["file"] === "string" && named["file"].startsWith("sha256:") && typeof named["path"] === "string") throw new Error(`${name}.from names a write receipt, not content: the file it names stands at ${named["file"]}; pass that reference as from`)
            // A receipt of any tool is words about an act, never the bytes of a file (db-wal-recovery 2026-09-09: a exec
            // receipt of 1483 bytes was written over the WAL).
            if (((typeof named["exitCode"] === "number" || named["exitCode"] === null) && "stdout" in named && "stderr" in named)
              || (typeof named["process"] === "string" && typeof named["state"] === "string" && Array.isArray(named["events"]))) throw new Error(`${name}.from names a tool receipt, not content: a receipt says what an act did; a file's bytes stand at the address the receipt's files field names (stood or earlier), a stream that rested as its own Block at the address its stdout or stderr names, and text shown inline is passed as text`)
            const keys = Object.keys(named)
            if (typeof named["path"] === "string" && keys.every((key) => ["path", "text", "from", "replace", "edits", "cwd"].includes(key)) && keys.some((key) => ["text", "from", "edits"].includes(key))) throw new Error(`${name}.from names a call argument, not content: ${typeof named["text"] === "string" ? "its text is the content, pass it as text" : typeof named["from"] === "string" ? `its from ${named["from"]} is the content, pass that as from` : "read_file the file and pass the reference its receipt names"}`)
          }
          source = memory.append(block.data(), [])
        }
        const block = memory.get(source)
        if (block === undefined) throw new Error(`${name} source does not stand: ${source}`)
        if (block.data().length > this.#limits.bytes) throw new Error(past("the content to write", block.data().length, name, this.#limits.bytes, "assemble it on the computer with exec"))
        let outcome: "created" | "replaced" | "stood" = "created"
        if (standing !== undefined) {
          outcome = standing.equals(source) ? "stood" : "replaced"
          if (outcome === "replaced" && args["replace"] === undefined && !own) throw new Error(`${name} refused: ${path} already stands (${current!.size} bytes); change it with edit_file {path, from: "${reference(standing)}", edits} at the cost of the changed lines, or replace it whole with write_file {path, from: "${reference(source)}", replace: "${reference(standing)}"}: the text you sent stands at ${reference(source)} and need not be sent again, replace names its standing content`)
          if (args["replace"] !== undefined && !standing.equals(argumentEdge(memory, invocation.argument, args["replace"], `${name}.replace`))) throw new Error(`${name} refused: replace does not name the standing content of ${path}; the standing content is "${reference(standing)}" (${current!.size} bytes): repeat this call with replace: that reference, or read_file it first`)
        } else if (args["replace"] !== undefined) throw new Error(`${name}.replace names standing content, but nothing stands at ${path}; write without replace`)
        if (outcome !== "stood") await this.#files.write(path, fileValue(block.data()))
        this.#written.set(path, source)
        await this.#workspace?.saw(path, source)
        // A replaced receipt names what it replaced, so the earlier version is one write_file {from, replace} away.
        // A write over standing bytes names what stood and the road back, as the files note of a line does
        // (adaptive-rejection-sampler 2026-09-10: a passing version replaced by a broken one, never put back).
        return appendValue(memory, { file: reference(source), path, bytes: block.data().length, outcome, ...(outcome === "replaced" ? { replaced: reference(standing!), note: `what stood rests at ${reference(standing!)}: write_file {"path":${JSON.stringify(path)},"from":"${reference(standing!)}"} puts it back` } : {}) }, `${name} receipt`)
      })
  }

  #editFile(): Tool {
    const name = "edit_file"
    const definition: ToolDefinition = {
      name,
      description: "Change one UTF-8 workspace file by exact text replacements and line insertions, all at once or not at all: the road for every change to a standing file, at the cost of the changed lines only. from is the source Block the edits are applied to: the standing content as read_file returned it or as the file field of the last write_file or edit_file receipt names it; a different standing content is refused, and the replacement is atomic. All edits are located in that immutable source before any replacement. The receipt names the new content as file, the compare value for the next edit, and quotes each changed place with its line numbers; the file is not echoed. An edit whose new text already stands once where old is absent counts as already made; when no edit changes anything the receipt says so and the file is not written.",
      parameters: {
        type: "object",
        required: ["path", "from", "edits"],
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          from: { type: "string", pattern: REFERENCE_PATTERN },
          edits: { type: "array", description: "All anchors address the same original file. Regions must not overlap, including a smaller edit inside a larger replacement. Combine such changes into one replacement; dependent edits use separate calls with the preceding receipt's file as from.", minItems: 1, items: { type: "object", required: ["new"], additionalProperties: false, properties: {
            old: { type: "string", description: "Exact text currently in the file, copied from read_file; found exactly or up to line endings, trailing whitespace, indentation and typographic punctuation. Exclusive with after." },
            new: { type: "string", description: "The replacement text (empty deletes old), or the text to insert after the named line." },
            all: { type: "boolean", description: "Replace every site old names; otherwise old must name exactly one." },
            expect: { type: "integer", minimum: 1, description: "Require exactly this many sites for old. A count, never a line number and never text." },
            after: { type: "integer", minimum: 0, description: "Insert new after this 1-based line; 0 inserts at the beginning. Exclusive with old." },
          } } },
        },
      },
    }
    return fileTool(definition,
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, definition)
        exactArguments(args, ["path", "from", "edits"])
        const path = pathArgument(args, name)
        const expected = argumentEdge(memory, invocation.argument, args["from"], `${name}.from`)
        const expectedBlock = memory.get(expected)
        if (expectedBlock === undefined) throw new Error(`${name} source does not stand: ${expected}`)
        let source: string
        try { source = decodeUtf8(expectedBlock.data()) } catch { throw new Error(`${name} source is not UTF-8`) }
        const current = await this.#files.read(path)
        if (current === undefined) throw new Error(await absent(this.#files, path))
        if (current.kind !== "file") throw new Error(`${name} changes one file and ${path} is a directory; name a file under it`)
        if (current.size > this.#limits.bytes) throw new Error(past(path, current.size, name, this.#limits.bytes, "change it with exec using the attached shell"))
        const currentAddress = memory.append(await fileBytes(current), [])
        // The refusal names the cause: an old text absent from a from that is not the standing content is a stale
        // compare value, not a copying error, and only a replay of an edit already made passes such a from. The
        // refusal carries the standing reference, the literal repair.
        const stale = !currentAddress.equals(expected)
        const staleRefusal = (): Error => new Error(`${name} refused: from does not name the standing content of ${path}; the standing content is "${reference(currentAddress)}" (${current.size} bytes): pass that reference as from, with old copied from the lines this window shows of the file; read_file the region again only when no window of it stands here`)
        let applied: ReturnType<typeof applyEdits>
        let located: string | undefined
        try { applied = applyEdits(source, editArguments(args["edits"]), path) } catch (error) {
          if (!stale) throw error
          // A stale from whose every old text locates in the standing content asks for exactly what it would ask of
          // the standing content: the anchors are the precondition, the pin was a guess at an address (19 refusals
          // over rounds h to j, each a generation and often a read). The receipt names the version the edits landed on.
          try { applied = applyEdits(decodeUtf8(await fileBytes(current)), editArguments(args["edits"]), path) } catch { throw staleRefusal() }
          located = `from named an earlier version of ${path}; every edit located in the standing content ${reference(currentAddress)} and was applied there`
        }
        const resultBytes = encodeUtf8(applied.text)
        if (resultBytes.length > this.#limits.bytes) throw new Error(past(`the edited ${path}`, resultBytes.length, name, this.#limits.bytes, "change it with exec using the attached shell"))
        const result = memory.append(resultBytes, [])
        // The changed lines are the receipt: the new content stands as its own Block the receipt names, and only the
        // places that changed are quoted, so a one-line edit of a long file costs the window one line, not the file.
        const unchanged = currentAddress.equals(result)
        if (!unchanged && stale && located === undefined) throw staleRefusal()
        if (!unchanged) await this.#files.write(path, fileValue(resultBytes))
        this.#written.set(path, result)
        await this.#workspace?.saw(path, result)
        const back = `what stood rests at ${reference(currentAddress)}: write_file {"path":${JSON.stringify(path)},"from":"${reference(currentAddress)}"} puts it back`
        return appendValue(memory, { file: reference(result), bytes: resultBytes.length, changed: applied.changed, ...(unchanged ? { note: `every edit already stood; ${path} was not written` } : { replaced: reference(currentAddress), note: located === undefined ? back : `${located}; ${back}` }) }, `${name} receipt`)
      })
  }

  #importDirectory(): Tool {
    const name = "import_directory"
    const definition: ToolDefinition = {
      name,
      description: "Import one complete workspace directory into an immutable directory graph: every file's bytes enter memory, within the host byte, entry and depth limits. Use it to capture or hand off a tree, not to look around: list with exec using the attached shell and read one file with read_file. Each directory Block contains canonical JSON entries [{name,kind,edge}], whose edge integers index that Block's canonical edge set. Use load on a visible child Address to descend.",
      parameters: { type: "object", required: ["path"], additionalProperties: false, properties: { path: { type: "string" } } },
    }
    return fileTool(definition,
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, definition)
        exactArguments(args, ["path"])
        const path = pathArgument(args, name)
        const value = await this.#files.read(path)
        if (value === undefined) throw new Error(await absent(this.#files, path))
        if (value.kind !== "directory") throw new Error(`${name} takes a directory and ${path} is a file; read one file with read_file`)
        admit(value, this.#limits, `${name} copies every file under ${path} into memory`, path)
        return manifest(value, memory)
      })
  }

  #exportDirectory(): Tool {
    const name = "export_directory"
    const definition: ToolDefinition = {
      name,
      description: "Export one visible immutable directory graph, as import_directory returned it, to an absent workspace path. Repeating the same export is idempotent; a different standing destination is refused. The returned value is the exported graph.",
      parameters: { type: "object", required: ["path", "from"], additionalProperties: false, properties: { path: { type: "string" }, from: { type: "string", pattern: REFERENCE_PATTERN } } },
    }
    return fileTool(definition,
      async (memory, invocation) => {
        const args = argumentObject(memory, invocation.argument, definition)
        exactArguments(args, ["path", "from"])
        const path = pathArgument(args, name)
        const source = argumentEdge(memory, invocation.argument, args["from"], `${name}.from`)
        const value = directoryEntries(memory, source, this.#limits)
        const standing = await this.#files.read(path)
        if (standing !== undefined) {
          if (standing.kind !== "directory") throw new Error(`${name} destination ${path} is a file; name an absent path or a directory`)
          admit(standing, this.#limits, `${name} compares the standing tree at ${path}`, path)
          if ((await manifest(standing, memory)).equals(source)) return source
          throw new Error(`${name} refused: ${path} already stands with different content; remove it with exec using the attached shell or export to another path`)
        }
        await this.#files.write(path, value)
        return source
      })
  }
}
