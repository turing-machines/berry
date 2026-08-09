/**
 * A SCREEN written out in the model's own words (§13).
 *
 * A pass folds into text and media parts, and no model can author a media
 * part: bytes it wants to SHOW have to arrive as words. A card already had
 * that road — an interface envelope written in the message. A page had
 * none: its bytes could only become a blob through the workspace (write a
 * file, import it), so the cheap lane rendered live and the expensive lane
 * got demonstrated as source. This module is the page's half of that road,
 * and the one place that decides WHICH LANE a fence takes.
 *
 * Two things are declared in a fence's opening line, and they are not the
 * same thing:
 *
 * - the MARK (`screen`) says this is an ACT, not an example. Without it a
 *   fence is source the model is showing, as fences have always been.
 * - the LANGUAGE says what the content IS, and therefore which lane it
 *   takes: `html` is bytes — a page, settled as a `text/html` blob.
 *   Anything else — `json`, or no language at all — is not bytes. It stays
 *   in the words, where the surface's own readers find the interface.
 *
 * THE TYPE IS DECLARED, NEVER SNIFFED (§7). The first cut of this reader
 * decided the lane by peeking inside the fence — bytes that parsed as an
 * envelope stayed words — and a live tape walked straight around it: asked
 * for an example of generated interfaces, the model marked its fence and
 * wrote the spec's BODY without the envelope key, so the card left the
 * message as a page of raw JSON standing in the pane while the words said
 * "a card, right here in the chat". A sniff is a wall a model climbs; a
 * declaration is a law it can read.
 *
 * The bytes LEAVE the text. What the model wrote is a page, not a
 * paragraph; keeping the document in the message would print it as prose
 * to the reader and re-inflate it into every later context window, while
 * the blob it becomes carries a cheap descriptor and a real address the
 * model can point at again.
 */

import { isSafePath } from "./tree.ts"

/** A screen is one self-contained document; its bytes wear this type. */
export const SCREEN_MEDIA_TYPE = "text/html"

const OPENING = /^[ \t]*```([^\n`]*)$/
const CLOSING = /^[ \t]*```[ \t]*$/

/** What a fence's opening line declares. Absent when it declares nothing:
 * ordinary source, which is what a fence has always been. */
export type FenceMark = "bytes" | "interface"

/** The mark, read charitably: any word order, any casing, with or without
 * a language beside it — ```html screen, ```screen, ```screen html. */
const MARKED = /(^|[\s,;])screens?([\s,;]|$)/i

/** The languages that ARE bytes on this road, each with the type its
 * bytes wear. THE TYPE IS DECLARED (§7): the language in the opening line
 * names it, and no byte is ever sniffed to find out what it is. A model
 * marking anything else composed an interface, not a file it wrote.
 *
 * Only text languages live here, because a fence carries text. Binary
 * assets enter through import_file and are addressed absolutely as
 * /blobs/<id> — a tree needs no second road for them. */
const BYTE_TYPES: Readonly<{ [language: string]: string }> = {
  html: SCREEN_MEDIA_TYPE,
  htm: SCREEN_MEDIA_TYPE,
  xhtml: SCREEN_MEDIA_TYPE,
  html5: SCREEN_MEDIA_TYPE,
  js: "text/javascript",
  mjs: "text/javascript",
  javascript: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
}

/**
 * What a marked fence declares about its bytes: the type they wear, and
 * the path they take inside a tree when the author named one. The
 * opening line is a list of words, read as words — `path=scene.js`,
 * `file="scene.js"`, or the bare relative path a model writes beside the
 * language. Order never matters, because a model writes them in any.
 */
export type ByteDeclaration = Readonly<{
  mediaType: string
  path?: string
  at?: string
  /** An `at=` this reader could not turn into a block address, kept
   * VERBATIM. A near-miss is an attempt, and an attempt that vanishes is
   * the worst outcome there is: a live tape watched a model name a block
   * it had just imported, watched the word fall on the floor, and watched
   * the empty fence body settle as a ZERO-BYTE page which then shipped as
   * a screen. Nobody was told anything. */
  unreadableAt?: string
}>

const NAMED_PATH = /^(?:path|file|name|src)=["']?(.+?)["']?$/i
/** A file that ALREADY EXISTS in the graph, taking its place in a tree
 * by path. A live tape needed this and had no gesture for it: the model
 * had imported a megabyte of library as a blob, wanted it in the tree
 * beside its page, and — finding no road — invented an envelope of its
 * own, which the machine dutifully turned into a page of raw JSON. One
 * mechanism, two sources: the bytes are in the fence, or they are already
 * a block. */
/** A block address as the machine spells it, and as a model writes it when
 * it copies the digest alone — the prefix is OUR spelling of a sha256, not
 * a fact the author has to know. */
const NAMED_BLOCK = /^(?:at|block|from)=["']?(?:sha256:)?([0-9a-f]{64})["']?$/i
/** The SHAPE of naming a block, whatever stands after it. What matches
 * this and not the reader above is a mistake to report, never to drop. */
const NAMES_A_BLOCK = /^(?:at|block|from)=(.*)$/i
const LOOKS_LIKE_PATH = /^(?:[\w.-]+\/)*[\w-]+\.[\w]+$/

const typeOfPath = (path: string): string | undefined => {
  const dot = path.lastIndexOf(".")
  return dot === -1 ? undefined : BYTE_TYPES[path.slice(dot + 1).toLowerCase()]
}

export const byteDeclaration = (info: string): ByteDeclaration | undefined => {
  if (!MARKED.test(info)) return undefined
  const words = info.split(/[\s,;]+/).filter((word) => word !== "")
  let named: string | undefined
  let bare: string | undefined
  let language: string | undefined
  let at: string | undefined
  let unreadableAt: string | undefined
  for (const word of words) {
    const held = NAMED_BLOCK.exec(word)
    if (held !== null) {
      at ??= `sha256:${held[1]!.toLowerCase()}`
      continue
    }
    const attempted = NAMES_A_BLOCK.exec(word)
    if (attempted !== null) {
      unreadableAt ??= attempted[1] === "" ? word : attempted[1]!
      continue
    }
    const declared = NAMED_PATH.exec(word)
    if (declared !== null) named ??= declared[1]
    else if (LOOKS_LIKE_PATH.test(word)) bare ??= word
    else if (language === undefined && BYTE_TYPES[word.toLowerCase()] !== undefined) language = word.toLowerCase()
  }
  const claimed = named ?? bare
  const path = claimed !== undefined && isSafePath(claimed) ? claimed : undefined
  // The path names the type when the language does not — a file called
  // scene.js IS javascript, and a model rarely writes both.
  const mediaType =
    (language === undefined ? undefined : BYTE_TYPES[language]) ?? (path === undefined ? undefined : typeOfPath(path))
  if (mediaType === undefined) return undefined
  return {
    mediaType,
    ...(path === undefined ? {} : { path }),
    // With a path the block takes that place in a tree; without one the
    // fence IS a pin of that block — a live tape wrote exactly that form,
    // and dropping the naming left an empty body to settle as a ZERO-BYTE
    // page. What the author named is never dropped.
    ...(at !== undefined ? { at } : {}),
    ...(at === undefined && unreadableAt !== undefined ? { unreadableAt } : {}),
  }
}

/**
 * The file a bare screen address opens (the /ui door): `index.html` when
 * the author wrote one, else the first page in the tree. A tree with no
 * page is a bundle of files and wears no face. This is the SCREEN door's
 * reading of a neutral tree — another consumer derives its own entry, or
 * none.
 */
const HTML_PATH = /\.x?html?5?$/i

export const screenEntryOf = (files: ReadonlyMap<string, string>): string | undefined =>
  files.has("index.html") ? "index.html" : [...files.keys()].find((path) => HTML_PATH.test(path))

/**
 * Files a screen tree REFERENCES and does not contain.
 *
 * A page in a tree addresses its siblings by relative path — that is the
 * whole reason it ships as a tree. A path that names nothing loads
 * nothing, and the browser says so to itself: a live tape shipped a game
 * whose `index.html` pulled `./app.js` that was never written in, and the
 * user got a dark screen with a HUD and no game while the author believed
 * it had shipped three files.
 *
 * Only UNAMBIGUOUS references are read: the `src`/`href` an element is
 * loaded by, and a static module import. What is built at runtime is not
 * guessed at — a fact invented here would be worse than the silence.
 */
const ATTRIBUTE_REFS = [/\b(?:src|href)\s*=\s*["']([^"'>]+)["']/gi]
/** ESM references are read by the MODULE RESOLUTION they actually get: a
 * specifier is a URL only when it starts with `./`, `../` or `/` — a BARE
 * one, the naked library name a module states, is resolved by the import
 * map and never against the tree origin. A live tape paid for the guess:
 * a working page importing its 3D library through its own import map drew
 * an incompleteness fault, and the model rewrote a correct page twice
 * chasing a file that was never missing. A fact invented here is worse
 * than the silence. */
const MODULE_REFS = [/\bfrom\s+["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g]

const relativeRef = (target: string): string | undefined => {
  const trimmed = target.trim()
  if (trimmed === "" || trimmed.startsWith("/") || trimmed.startsWith("#") || trimmed.includes("://")) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return undefined
  const path = trimmed.replace(/^\.\//, "").split(/[?#]/)[0]!
  return path === "" || !isSafePath(path) ? undefined : path
}

export const danglingReferences = (
  files: readonly Readonly<{ path: string; text: string }>[],
  held: ReadonlySet<string>,
): readonly Readonly<{ from: string; target: string }>[] => {
  const missing: { from: string; target: string }[] = []
  const note = (from: string, raw: string): void => {
    const target = relativeRef(raw)
    if (target === undefined || held.has(target)) return
    if (!missing.some((seen) => seen.from === from && seen.target === target)) {
      missing.push({ from, target })
    }
  }
  for (const file of files) {
    for (const pattern of ATTRIBUTE_REFS) {
      for (const match of file.text.matchAll(pattern)) note(file.path, match[1] ?? "")
    }
    for (const pattern of MODULE_REFS) {
      for (const match of file.text.matchAll(pattern)) {
        const specifier = (match[1] ?? "").trim()
        // Only a URL-shaped specifier can name a tree file.
        if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/")) {
          note(file.path, specifier)
        }
      }
    }
  }
  return missing
}

/**
 * What the fence opened by this line declares — the ONE decision, made in
 * one place, read by the machine (which lane settles bytes) and by the
 * surface (which lane draws an interface) alike.
 */
export const fenceMark = (info: string): FenceMark | undefined => {
  if (!MARKED.test(info)) return undefined
  return byteDeclaration(info) === undefined ? "interface" : "bytes"
}

/**
 * A fence that DECLARED an interface and cannot hold one: its body is not
 * valid JSON. The declaration is a promise, and a broken promise is a
 * defect the author is the only one who can mend — but the author cannot
 * see what was drawn. A live tape paid for the silence: one stray `}` in a
 * card, and the chat showed the raw source while the model's own words
 * explained the interface it believed it had drawn.
 *
 * Only SYNTAX is judged here. What a valid interface must contain is the
 * surface's vocabulary, and the machine never guesses at it.
 */
export type UnreadableFence = Readonly<{ declared: string; reason: string }>

/**
 * Does this look like an interface envelope? Structure only, and NEVER a
 * decision: the lane is chosen by the DECLARATION and by nothing else
 * (§7). This is for the one thing a declaration cannot do — tell its
 * author it was probably a slip. A live tape declared a page and wrote a
 * card inside it; the machine did as it was told, and the pane showed raw
 * JSON where an interface was meant to stand.
 */
export const looksLikeInterface = (body: string): boolean => {
  const trimmed = body.trim()
  if (!trimmed.startsWith("{")) return false
  try {
    const value: unknown = JSON.parse(trimmed)
    return typeof value === "object" && value !== null && ("screen" in value || "surface" in value)
  } catch {
    return false
  }
}

/**
 * THE MACHINE'S OWN ANNOUNCEMENT, and the reader that takes it back.
 *
 * A settled screen never stands in the model's window as the fence its
 * author wrote: a tree projects as ONE bracket line naming the manifest
 * and its files (the composer prints it with `screenTreeLine` below), a
 * lone blob as the descriptor line the wire prints for every byte part.
 * Models copy what they see, and three tapes paid for the copying: one
 * echoed the raw manifest projection and nothing settled; one ended its
 * answer with the descriptor line verbatim, meaning "here is the screen";
 * and one wrote the whole tree announcement as prose — a confabulated
 * manifest id around the REAL blob ids the machine had given it — and the
 * claim settled as inert words, leaving "To show it again" standing on the
 * eternal record over an address that names NOTHING.
 *
 * So the projection is a shape the machine itself reads back: an echoed
 * line is the model performing the act its window shows it performed
 * before, never prose. What the settlement does with the resolved echo —
 * pin, mint, or refuse loudly — is the settlement's law; here is only the
 * FORMAT, both directions in one place so they cannot drift. The closing
 * bracket is optional, because live echoes drop it.
 */
export type EchoedProjection =
  | Readonly<{ kind: "blob"; block: string; mediaType: string }>
  | Readonly<{ kind: "tree"; block: string; files: readonly Readonly<{ path: string; block: string }>[] }>

/** How a screen tree stands in its author's window: the manifest, its
 * files with the pins a revision needs, and the two gestures — re-showing
 * and revising — named at the point of use. */
export const screenTreeLine = (
  block: string,
  entry: string | undefined,
  files: readonly Readonly<{ path: string; block: string }>[],
): string => {
  const listed = files.map((file) => `${file.path} at=${file.block}`).join("; ")
  return `[screen tree ${block}${entry === undefined ? "" : ` — entry ${entry}`}: ${listed}. To show it again: {"screen": {"block": "${block}"}}. To revise it, write marked fences — path=<name> with new bytes, or path=<name> at=<block> for bytes already in the graph.]`
}

const ECHOED_BLOB = /^\[blob block (sha256:[0-9a-f]{64}): (\S+?\/[^,\s\]]+)[^\n]*$/
const ECHOED_TREE = /^\[screen tree (sha256:[0-9a-f]{64})[^\n]*$/
/** A file pair inside the tree line: the token before `at=` is the
 * path, exactly as `screenTreeLine` prints it. The teaching tail's
 * `at=<block>` never matches — only a spelled-out digest is a pin. */
const ECHOED_FILE = /(\S+) at=(sha256:[0-9a-f]{64})/g

export const echoedProjectionLine = (line: string): EchoedProjection | undefined => {
  const blob = ECHOED_BLOB.exec(line)
  if (blob !== null) return { kind: "blob", block: blob[1]!, mediaType: blob[2]! }
  const manifest = ECHOED_TREE.exec(line)
  if (manifest === null) return undefined
  const files: { path: string; block: string }[] = []
  for (const match of line.matchAll(ECHOED_FILE)) {
    const path = match[1]!
    if (!isSafePath(path)) continue
    if (!files.some((file) => file.path === path)) files.push({ path, block: match[2]! })
  }
  return { kind: "tree", block: manifest[1]!, files }
}

/** The first echoed projection LINE in a text, with the span it occupies.
 * Line-anchored on both sides: a mention inside a sentence is words about
 * the shape, not the shape. */
export const findEchoedProjection = (
  text: string,
): Readonly<{ start: number; end: number; echo: EchoedProjection }> | undefined => {
  let start = 0
  for (;;) {
    const newline = text.indexOf("\n", start)
    const end = newline === -1 ? text.length : newline
    const echo = echoedProjectionLine(text.slice(start, end))
    if (echo !== undefined) return { start, end, echo }
    if (newline === -1) return undefined
    start = newline + 1
  }
}

/** A run of the model's text: words, a page written out in them, a page
 * still being written, or a fence that DECLARED an interface — both sides
 * need these without guessing: the machine keeps the words it can see and
 * judges the declared promise, the surface draws the card or says a screen
 * is on its way instead of streaming source. */
export type WrittenRun =
  | Readonly<{ kind: "text"; text: string }>
  /** Bytes the author wrote out: one file, with the type it declared and
   * the path it takes inside a tree when it named one. A file with no
   * path is a screen standing by itself, as it has always been. */
  | Readonly<{ kind: "screen"; html: string; mediaType: string; path?: string; at?: string; unreadableAt?: string }>
  | Readonly<{ kind: "opening"; source: string; html: string }>
  /** A closed fence marked as an INTERFACE: its source stays words (the
   * record is never tidied), its body is the declared promise both sides
   * judge — the surface draws it, the machine reports a body that is not
   * valid JSON. ONE walk finds it; a second scanner of the same fences
   * once let the two sides disagree on where an interface stood. */
  | Readonly<{ kind: "interface"; source: string; body: string; declared: string }>

/**
 * Split one text piece into runs — THE one fence walk both sides read. A
 * fence whose opening declares BYTES leaves the words; a fence marked as
 * an INTERFACE is classified with its source kept verbatim; an ordinary
 * fence is text, as fences have always been.
 *
 * A byte fence that never closes is not a page yet: it comes back as
 * `opening` carrying its source verbatim, fence line and all. An interface
 * fence that never closes stays WORDS exactly as written — the pass ended
 * mid-card, and there is nothing to draw or judge yet.
 */
export const splitWrittenScreens = (text: string): readonly WrittenRun[] => {
  const runs: WrittenRun[] = []
  const words: string[] = []
  let opening: string | undefined
  let mark: FenceMark | undefined
  let info = ""
  let declaration: ByteDeclaration | undefined
  let body: string[] = []
  // Text comes back EXACTLY as written, never tidied: an assistant message
  // is data — a live witness caught a trimmed trailing newline leaving a
  // process that reads a LINE from stdin waiting forever. Only a run with
  // nothing at all in it is dropped.
  const flush = (): void => {
    const joined = words.join("\n")
    words.length = 0
    if (joined !== "") runs.push({ kind: "text", text: joined })
  }
  for (const line of text.split("\n")) {
    if (opening === undefined) {
      const fence = OPENING.exec(line)
      const declared = fence === null ? undefined : fenceMark(fence[1]!)
      if (fence !== null && declared !== undefined) {
        opening = line
        mark = declared
        info = fence[1]!.trim()
        declaration = declared === "bytes" ? byteDeclaration(fence[1]!) : undefined
        body = []
      } else {
        words.push(line)
      }
      continue
    }
    if (CLOSING.test(line)) {
      flush()
      if (mark === "bytes") {
        const declared = declaration!
        runs.push({
          kind: "screen",
          html: body.join("\n"),
          mediaType: declared.mediaType,
          ...(declared.path === undefined ? {} : { path: declared.path }),
          ...(declared.at === undefined ? {} : { at: declared.at }),
          ...(declared.unreadableAt === undefined ? {} : { unreadableAt: declared.unreadableAt }),
        })
      } else {
        runs.push({
          kind: "interface",
          source: [opening, ...body, line].join("\n"),
          body: body.join("\n"),
          declared: info,
        })
      }
      opening = undefined
      continue
    }
    body.push(line)
  }
  flush()
  if (opening !== undefined) {
    if (mark === "bytes") {
      runs.push({ kind: "opening", source: [opening, ...body].join("\n"), html: body.join("\n") })
    } else {
      runs.push({ kind: "text", text: [opening, ...body].join("\n") })
    }
  }
  return runs
}
