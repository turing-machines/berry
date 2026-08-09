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
 * /blobs/<id> — a package needs no second road for them. */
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
 * the path they take inside a package when the author named one. The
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
/** A file that ALREADY EXISTS in the graph, taking its place in a package
 * by path. A live tape needed this and had no gesture for it: the model
 * had imported a megabyte of library as a blob, wanted it in the package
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
    // With a path the block takes that place in a package; without one the
    // fence IS a pin of that block — a live tape wrote exactly that form,
    // and dropping the naming left an empty body to settle as a ZERO-BYTE
    // page. What the author named is never dropped.
    ...(at !== undefined ? { at } : {}),
    ...(at === undefined && unreadableAt !== undefined ? { unreadableAt } : {}),
  }
}

/** A path INSIDE a package and nowhere else: relative, no climbing, no
 * root, no scheme. A door that resolves anything else is a second road
 * into the graph. */
export const isSafePath = (path: string): boolean =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !path.includes("://") &&
  !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")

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

export const unreadableInterfaces = (text: string): readonly UnreadableFence[] => {
  const found: UnreadableFence[] = []
  let declared: string | undefined
  let body: string[] = []
  for (const line of text.split("\n")) {
    if (declared === undefined) {
      const fence = OPENING.exec(line)
      if (fence !== null && fenceMark(fence[1]!) === "interface") {
        declared = fence[1]!.trim()
        body = []
      }
      continue
    }
    if (!CLOSING.test(line)) {
      body.push(line)
      continue
    }
    try {
      JSON.parse(body.join("\n"))
    } catch (error) {
      found.push({ declared, reason: error instanceof Error ? error.message : String(error) })
    }
    declared = undefined
  }
  return found
}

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

/** A run of the model's text: words, a page written out in them, or a page
 * still being written — the last one is not bytes yet, and both sides need
 * to know that without guessing: the machine keeps the words it can see,
 * the surface says a screen is on its way instead of streaming source. */
export type WrittenRun =
  | Readonly<{ kind: "text"; text: string }>
  /** Bytes the author wrote out: one file, with the type it declared and
   * the path it takes inside a package when it named one. A file with no
   * path is a screen standing by itself, as it has always been. */
  | Readonly<{ kind: "screen"; html: string; mediaType: string; path?: string; at?: string; unreadableAt?: string }>
  | Readonly<{ kind: "opening"; source: string; html: string }>

/**
 * Split one text piece into runs. Only a fence whose opening declares BYTES
 * leaves the words; an interface fence and an ordinary fence are text, and
 * the readers that know interfaces meet them there.
 *
 * A byte fence that never closes is not a page yet: it comes back as
 * `opening` carrying its source verbatim, fence line and all, so a caller
 * that must keep words keeps exactly what the model wrote and nothing else
 * in the message is disturbed.
 */
export const splitWrittenScreens = (text: string): readonly WrittenRun[] => {
  const runs: WrittenRun[] = []
  const words: string[] = []
  let opening: string | undefined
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
      const declared = fence === null ? undefined : byteDeclaration(fence[1]!)
      if (fence !== null && declared !== undefined) {
        opening = line
        declaration = declared
        body = []
      } else {
        words.push(line)
      }
      continue
    }
    if (CLOSING.test(line)) {
      flush()
      const declared = declaration!
      runs.push({
        kind: "screen",
        html: body.join("\n"),
        mediaType: declared.mediaType,
        ...(declared.path === undefined ? {} : { path: declared.path }),
        ...(declared.at === undefined ? {} : { at: declared.at }),
        ...(declared.unreadableAt === undefined ? {} : { unreadableAt: declared.unreadableAt }),
      })
      opening = undefined
      continue
    }
    body.push(line)
  }
  flush()
  if (opening !== undefined) runs.push({ kind: "opening", source: [opening, ...body].join("\n"), html: body.join("\n") })
  return runs
}
