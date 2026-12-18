// Single source of truth for Berry's versioned multi-file patch grammar,
// line-exact hunk resolution and application, shared by Workspace and Shell UI.

export const maxPatchFiles = 32
export const maxPatchHunks = 64

export const fileVersionHexLength = 12
export const fileVersionPattern = /^v:[a-f0-9]{12}$/
export const fileVersionSchema = {type: 'string', pattern: '^v:[a-f0-9]{12}$'} as const

export function isFileVersion(value: unknown): value is string {
  return typeof value === 'string' && fileVersionPattern.test(value)
}

export function fileVersionFromHex(hex: string): string {
  if (!/^[a-f0-9]{12,}$/.test(hex)) throw new Error('Expected lowercase hexadecimal digest')
  return 'v:' + hex.slice(0, fileVersionHexLength)
}

export function fileVersionFromDigest(digest: string): string {
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Expected canonical sha256 digest')
  return 'v:' + digest.slice(7, 7 + fileVersionHexLength)
}

export type PatchRow = Readonly<{kind: 'context' | 'removed' | 'added'; text: string}>
export type PatchHunk = Readonly<{
  anchor?: string
  seek?: readonly (readonly string[])[]
  eof?: true
  rows: readonly PatchRow[]
  oldLines: readonly string[]
  newLines: readonly string[]
}>
export type FilePatch = Readonly<{
  path: string
  version: string
  hunks: readonly PatchHunk[]
}>
export type HunkLocation = Readonly<{old: number; next: number}>

export class PatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PatchError'
  }
}

const beginMarker = '*** Begin Patch'
const endMarker = '*** End Patch'
const updatePrefix = '*** Update File:'
const eofMarker = '*** End of File'
const versionHeader = /^(.*\S)\s+(v:[a-f0-9]{12})$/

function parseHunkHeader(line: string): string | undefined {
  if (line === '@@') return undefined
  let rest = line.slice(2).trim()
  const unified = /^-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(.*)$/.exec(rest)
  if (unified) rest = unified[1]!.trim()
  else if (rest.endsWith(' @@')) rest = rest.slice(0, -3).trim()
  return rest || undefined
}

function finalizeHunk(raw: readonly {kind: PatchRow['kind']; text: string; explicit: boolean}[],
  anchor: string | undefined, eof: boolean, hunkIndex: number, path: string): PatchHunk | {seekOnly: readonly string[]} {
  let end = raw.length
  while (end > 0 && !raw[end - 1]!.explicit) end--
  const rows: PatchRow[] = []
  const oldLines: string[] = []
  const newLines: string[] = []
  let changes = 0
  for (let i = 0; i < end; i++) {
    const {kind, text} = raw[i]!
    rows.push({kind, text})
    if (kind !== 'added') oldLines.push(text)
    if (kind !== 'removed') newLines.push(text)
    if (kind !== 'context') changes++
  }
  if (!oldLines.length) {
    throw new PatchError(`Hunk ${hunkIndex} in ${JSON.stringify(path)} must include at least one context (' ') or removed ('-') line to locate the change.`)
  }
  if (!changes) return {seekOnly: oldLines}
  const identical = oldLines.length === newLines.length && oldLines.every((line, i) => line === newLines[i])
  if (identical) {
    throw new PatchError(`Hunk ${hunkIndex} in ${JSON.stringify(path)} makes no change.`)
  }
  return {
    ...(anchor !== undefined && {anchor}),
    ...(eof && {eof: true as const}),
    rows,
    oldLines,
    newLines,
  }
}

export function parsePatch(text: string): readonly FilePatch[] {
  if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) {
    throw new PatchError('Expected UTF-8 text')
  }
  const lines = text.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line)
  let index = 0
  while (index < lines.length && lines[index]!.trim() === '') index++
  if (index >= lines.length || lines[index] !== beginMarker) {
    throw new PatchError(`Patch must start with '${beginMarker}'.`)
  }
  index++

  const files: FilePatch[] = []
  const seenPaths = new Set<string>()
  let closed = false

  while (index < lines.length) {
    const line = lines[index]!
    if (line === '') {index++; continue}
    if (line === endMarker) {closed = true; index++; break}
    if (line.startsWith('*** Add File:') || line.startsWith('*** Delete File:') || line.startsWith('*** Move to:')) {
      throw new PatchError(`Unsupported patch directive at line ${index + 1}: use files_write to create files and files_delete to delete files; files_edit only accepts '${updatePrefix} <path> <version>'.`)
    }
    if (!line.startsWith(updatePrefix)) {
      throw new PatchError(`Expected '${updatePrefix} <path> <version>' or '${endMarker}' at line ${index + 1}.`)
    }
    const header = versionHeader.exec(line.slice(updatePrefix.length).trim())
    if (!header) {
      throw new PatchError(`Invalid '${updatePrefix}' header at line ${index + 1}: expected '${updatePrefix} <path> <v:12hex>' with the exact observed version from files_read_text or files_search.`)
    }
    const path = header[1]!
    const version = header[2]!
    if (seenPaths.has(path)) throw new PatchError(`Duplicate file in patch: ${JSON.stringify(path)}. Combine hunks for the same file under one '${updatePrefix}' header.`)
    if (files.length >= maxPatchFiles) throw new PatchError(`A patch may update at most ${maxPatchFiles} files at once.`)
    seenPaths.add(path)
    index++

    const hunks: PatchHunk[] = []
    let pendingSeek: (readonly string[])[] = []
    while (index < lines.length) {
      const next = lines[index]!
      if (next === '') {index++; continue}
      if (next === endMarker || next.startsWith(updatePrefix)) break
      if (next.startsWith('*** ')) {
        if (next.startsWith('*** Add File:') || next.startsWith('*** Delete File:') || next.startsWith('*** Move to:')) {
          throw new PatchError(`Unsupported patch directive at line ${index + 1}: use files_write to create files and files_delete to delete files; files_edit only accepts '${updatePrefix} <path> <version>'.`)
        }
        throw new PatchError(`Unexpected patch directive ${JSON.stringify(next)} at line ${index + 1}.`)
      }
      if (next !== '@@' && !/^@@\s/.test(next)) {
        throw new PatchError(`Expected '@@' hunk header for ${JSON.stringify(path)} at line ${index + 1}.`)
      }
      if (hunks.length >= maxPatchHunks) {
        throw new PatchError(`File ${JSON.stringify(path)} exceeds the limit of ${maxPatchHunks} hunks per patch.`)
      }
      const anchor = parseHunkHeader(next)
      index++
      const raw: {kind: PatchRow['kind']; text: string; explicit: boolean}[] = []
      let eof = false
      while (index < lines.length) {
        const body = lines[index]!
        if (body === eofMarker) {eof = true; index++; break}
        if (body === '@@' || /^@@\s/.test(body) || body === endMarker || body.startsWith('*** ')) break
        if (body.startsWith(' ')) raw.push({kind: 'context', text: body.slice(1), explicit: true})
        else if (body.startsWith('-')) raw.push({kind: 'removed', text: body.slice(1), explicit: true})
        else if (body.startsWith('+')) raw.push({kind: 'added', text: body.slice(1), explicit: true})
        else if (body === '') raw.push({kind: 'context', text: '', explicit: false})
        else throw new PatchError(`Invalid patch line ${index + 1} in ${JSON.stringify(path)}: hunk lines must start with ' ', '-', or '+'.`)
        index++
      }
      const finalized = finalizeHunk(raw, anchor, eof, hunks.length, path)
      if ('seekOnly' in finalized) {
        if (eof) throw new PatchError(`Hunk ${hunks.length} in ${JSON.stringify(path)} makes no change.`)
        pendingSeek.push(finalized.seekOnly)
      } else {
        hunks.push(pendingSeek.length ? {...finalized, seek: pendingSeek} : finalized)
        pendingSeek = []
      }
    }
    if (pendingSeek.length) throw new PatchError(`Hunk ${hunks.length} in ${JSON.stringify(path)} makes no change.`)
    if (!hunks.length) throw new PatchError(`File ${JSON.stringify(path)} must contain at least one '@@' hunk.`)
    files.push({path, version, hunks})
  }

  if (!closed) throw new PatchError(`Patch must end with '${endMarker}'.`)
  while (index < lines.length && lines[index]!.trim() === '') index++
  if (index < lines.length) throw new PatchError(`Unexpected text after '${endMarker}' at line ${index + 1}.`)
  if (!files.length) throw new PatchError(`Patch must contain at least one '${updatePrefix} <path> <version>' section.`)
  return files
}

// Lightweight path extractor for UI labels even when a live activity preview truncates the patch body.
export function patchPaths(text: unknown): readonly string[] {
  if (typeof text !== 'string') return []
  const paths: string[] = []
  const seen = new Set<string>()
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line.startsWith(updatePrefix)) continue
    const body = line.slice(updatePrefix.length).trim()
    const match = /^(.*\S)\s+v:[a-f0-9….]*$/i.exec(body)
    const path = (match ? match[1]! : body).trim()
    if (path && !seen.has(path)) {seen.add(path); paths.push(path)}
  }
  return paths
}

export function formatPatch(files: readonly Readonly<{
  path: string
  version: string
  hunks: readonly Readonly<{anchor?: string; eof?: true; rows: readonly PatchRow[]}>[]
}>[]): string {
  const out = [beginMarker]
  for (const file of files) {
    out.push(`${updatePrefix} ${file.path} ${file.version}`)
    for (const hunk of file.hunks) {
      out.push(hunk.anchor ? `@@ ${hunk.anchor}` : '@@')
      for (const row of hunk.rows) {
        const prefix = row.kind === 'added' ? '+' : row.kind === 'removed' ? '-' : ' '
        out.push(prefix + row.text)
      }
      if (hunk.eof) out.push(eofMarker)
    }
  }
  out.push(endMarker)
  return out.join('\n')
}

export function resolveHunkMatch(
  matches: readonly number[],
  anchors: readonly number[],
  cursor: number,
  trimmedMatch: number | undefined,
  hunkIndex: number,
  path: string,
  anchored = false,
): number {
  let candidates = matches
  let scoped = anchored
  if (candidates.length > 1 && anchors.length > 0) {
    let anchorAt: number | undefined
    if (anchors.length === 1) anchorAt = anchors[0]!
    else if (anchored) anchorAt = anchors.find(at => at >= cursor)
    else if (cursor > 0) {
      const afterCursor = anchors.filter(at => at >= cursor)
      if (afterCursor.length === 1) anchorAt = afterCursor[0]!
    }
    if (anchorAt !== undefined) {
      const afterAnchor = candidates.filter(at => at >= anchorAt)
      if (afterAnchor.length) {
        candidates = afterAnchor
        scoped = true
      }
    }
  }
  if (candidates.length > 1 && cursor > 0) {
    const afterCursor = candidates.filter(at => at >= cursor)
    if (afterCursor.length === 1 || (scoped && afterCursor.length > 1)) candidates = afterCursor
  }
  if (candidates.length === 1) return candidates[0]!
  if (candidates.length > 1 && scoped) return candidates[0]!
  if (!candidates.length) {
    if (trimmedMatch !== undefined) {
      throw new PatchError(`Hunk ${hunkIndex} in ${JSON.stringify(path)}: no exact match was found (similar lines at line ${trimmedMatch + 1} have different indentation or trailing whitespace — match spaces and tabs exactly). No changes were written.`)
    }
    throw new PatchError(`Hunk ${hunkIndex} in ${JSON.stringify(path)}: no match was found. Read the current file and match its exact lines. No changes were written.`)
  }
  const shown = candidates.slice(0, 5).map(at => at + 1).join(', ') + (candidates.length > 5 ? '+' : '')
  throw new PatchError(`Hunk ${hunkIndex} in ${JSON.stringify(path)}: multiple matches were found (lines ${shown}); include more surrounding context lines to identify one occurrence. No changes were written.`)
}

type SourceLine = {text: string; ending: '\n' | '\r\n' | ''; origLine: number | null}

function splitSourceLines(source: string): {lines: SourceLine[]; defaultEol: '\n' | '\r\n'} {
  const lines: SourceLine[] = []
  let lf = 0, crlf = 0, from = 0, number = 1
  while (from < source.length) {
    const at = source.indexOf('\n', from)
    if (at < 0) {
      lines.push({text: source.slice(from), ending: '', origLine: number++})
      break
    }
    if (at > from && source.charCodeAt(at - 1) === 13) {
      lines.push({text: source.slice(from, at - 1), ending: '\r\n', origLine: number++})
      crlf++
    } else {
      lines.push({text: source.slice(from, at), ending: '\n', origLine: number++})
      lf++
    }
    from = at + 1
  }
  return {lines, defaultEol: crlf > lf ? '\r\n' : '\n'}
}

function findExactLines(lines: readonly SourceLine[], target: readonly string[], from: number): {matches: number[]; trimmedMatch: number | undefined} {
  const matches: number[] = []
  let trimmedMatch: number | undefined
  const maxStart = lines.length - target.length
  for (let start = from; start <= maxStart; start++) {
    let exact = true
    for (let k = 0; k < target.length; k++) {
      if (lines[start + k]!.text !== target[k]) {exact = false; break}
    }
    if (exact) {
      matches.push(start)
    } else if (trimmedMatch === undefined) {
      let trimmed = true
      for (let k = 0; k < target.length; k++) {
        if (lines[start + k]!.text.trim() !== target[k]!.trim()) {trimmed = false; break}
      }
      if (trimmed) trimmedMatch = start
    }
  }
  return {matches, trimmedMatch}
}

export function applyFileHunks(source: string, hunks: readonly PatchHunk[], path: string): {content: string; hunks: HunkLocation[]} {
  const {lines, defaultEol} = splitSourceLines(source)
  const applied: {old: number; next: number}[] = []
  let cursor = 0
  for (const [hunkIndex, hunk] of hunks.entries()) {
    const {oldLines, newLines, anchor, seek, eof, rows} = hunk
    if (seek) {
      for (const [seekIndex, seekLines] of seek.entries()) {
        const found = findExactLines(lines, seekLines, cursor)
        const at = resolveHunkMatch(found.matches, [], cursor, found.trimmedMatch, hunkIndex, path, seekIndex > 0)
        cursor = at + seekLines.length
      }
    }
    const matches: number[] = []
    let trimmedMatch: number | undefined
    const maxStart = lines.length - oldLines.length
    const minStart = seek ? cursor : 0
    const firstStart = eof ? Math.max(minStart, maxStart) : minStart
    for (let start = firstStart; start <= maxStart; start++) {
      if (eof && start + oldLines.length !== lines.length) continue
      let exact = true
      for (let k = 0; k < oldLines.length; k++) {
        if (lines[start + k]!.text !== oldLines[k]) {exact = false; break}
      }
      if (exact) {
        matches.push(start)
      } else if (trimmedMatch === undefined) {
        let trimmed = true
        for (let k = 0; k < oldLines.length; k++) {
          if (lines[start + k]!.text.trim() !== oldLines[k]!.trim()) {trimmed = false; break}
        }
        if (trimmed) trimmedMatch = start
      }
    }

    let anchors: number[] = []
    if (matches.length > 1 && anchor) {
      const anchorFrom = seek ? cursor : 0
      for (let i = anchorFrom; i < lines.length; i++) if (lines[i]!.text.trim() === anchor) anchors.push(i)
      if (!anchors.length) {
        for (let i = anchorFrom; i < lines.length; i++) if (lines[i]!.text.includes(anchor)) anchors.push(i)
      }
    }

    const start = resolveHunkMatch(matches, anchors, cursor, trimmedMatch, hunkIndex, path, Boolean(seek))
    const oldLine = lines[start]!.origLine ?? (start + 1)
    const nextLine = start + 1
    const delta = newLines.length - oldLines.length
    for (const prior of applied) {
      if (prior.next - 1 >= start + oldLines.length) prior.next += delta
    }
    applied.push({old: oldLine, next: nextLine})

    let sliceEol: '\n' | '\r\n' = defaultEol
    for (let k = 0; k < oldLines.length; k++) {
      const ending = lines[start + k]!.ending
      if (ending) {sliceEol = ending; break}
    }
    const lastEnding = lines[start + oldLines.length - 1]!.ending
    const replacement: SourceLine[] = []
    let oldCursor = 0
    for (const row of rows) {
      if (row.kind === 'removed') {oldCursor++; continue}
      if (row.kind === 'context') {
        const existing = lines[start + oldCursor++]!
        replacement.push({text: row.text, ending: existing.ending || sliceEol, origLine: existing.origLine})
      } else {
        replacement.push({text: row.text, ending: sliceEol, origLine: null})
      }
    }
    if (replacement.length) replacement[replacement.length - 1]!.ending = lastEnding
    lines.splice(start, oldLines.length, ...replacement)
    cursor = start + replacement.length
  }

  let content = ''
  for (const line of lines) content += line.text + line.ending
  return {content, hunks: applied}
}
