import type { JsonValue } from "../core/json.ts"
import { type BlockId, type Bytes } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import type { MessagePart } from "../core/message.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { StepView } from "./step-view.ts"
import type { DecodedPiece } from "../aci/types.ts"
import {
  type EchoedProjection,
  type UnreadableFence,
  danglingReferences,
  findEchoedProjection,
  looksLikeInterface,
  splitWrittenScreens,
} from "../aci/written-screen.ts"
import { readTree, treePayload } from "../aci/tree.ts"
import { messageBlock } from "./changes.ts"
import { machineProvenance } from "./types.ts"

/**
 * WHAT BECOMES OF A PASS'S WORDS — and what its author is told about the
 * parts that could not stand.
 *
 * A pass folds into text and media pieces, and no model can author a media
 * part: bytes it means to SHOW have to arrive as words. This hides the
 * translation from those words into the parts a message actually carries,
 * and the faults that translation discovers on the way. The two belong
 * together: every fault here is a finding OF this translation, and a new
 * finding is one edit, not two.
 *
 * THE LAWS, each bought on a tape:
 * - A page written in the model's own words settles as BYTES at the place
 *   it stands (§13), because the alternative — a file, an import, a pin —
 *   costs two acts against zero and a cost gradient decides which lane a
 *   model uses.
 * - Files that declared a PATH are one TREE under one manifest (§11):
 *   a page with an origin of its own can address its siblings, which is
 *   the whole reason a tree exists. A file already in the graph takes
 *   its place by naming its block — bytes are never written twice.
 * - The model's own text is DATA and is never tidied: a witness caught a
 *   trimmed trailing newline leaving a process that reads a LINE from
 *   stdin waiting forever.
 * - A fence that never closed is not bytes: the pass ended mid-document,
 *   and the words stand exactly as they were written.
 * - A fence that DECLARED an interface and does not hold valid JSON is a
 *   promise the surface cannot keep, and its author is the only one who
 *   can mend it while being the one who cannot see it. Syntax only —
 *   what an interface must CONTAIN is the surface's vocabulary and is
 *   never guessed here.
 * - A tree that NAMES a file it does not hold loads nothing, and the
 *   browser says so only to itself: a live tape shipped a game whose page
 *   pulled an `./app.js` that was never written in, and the user got a
 *   dark screen with a HUD and no game.
 * - The machine's own ANNOUNCEMENT of a settled screen, echoed by the
 *   model as prose, is the model re-performing the act its window showed
 *   it (§13): what it names and stands is pinned, a tree its real file
 *   pins fully describe is minted, and a claim naming nothing keeps its
 *   words and is refused to its author — a live tape settled the echo as
 *   inert prose, and "To show it again" stood on the eternal record over
 *   a confabulated address that named NOTHING.
 */
export type WordsDeps = Readonly<{
  records: RecordStore
  storeBlob: (bytes: Bytes, mediaType: string) => Promise<Block>
  clean: (text: string) => string
}>

/** The settlement of one pass's words: the parts the message will carry,
 * the blocks that must be committed with it, and what its author has to
 * be told once it lands. */
export type SettledWords = Readonly<{
  parts: readonly MessagePart[]
  blocks: readonly Block[]
  unreadable: readonly UnreadableFence[]
  dangling: readonly Readonly<{ from: string; target: string }>[]
  /** Bytes that settled as a page and read like an INTERFACE: the
   * declaration was obeyed, and its author is told it was probably a
   * slip. */
  misdeclared: readonly string[]
  /** Files declared with NOTHING in them and no readable source. Nothing
   * was written for these: a zero-byte page is not a page. */
  empty: readonly Readonly<{ path: string; named?: string }>[]
  /** Relative references written into a LONE page: a screen that settled
   * as one self-contained file has no directory, so every one of these
   * loads nothing — by construction, knowable at settle time. A live tape
   * shipped a game whose page pulled ./game.js and the user watched a
   * broken screen for the whole fault round-trip the machine could have
   * pre-empted right here. */
  lonely: readonly string[]
  /** Echoes of the machine's own screen announcement whose claims name
   * nothing in the graph: the words stand, the author is told, and no
   * dead address is ever blessed as a delivery. */
  unbacked: readonly Readonly<{ block: string; missing: readonly string[] }>[]
}>

const utf8 = new TextEncoder()

/** How one echoed line settles: a pin of what stands, a tree minted
 * from real file pins, or a refused claim with the ids that name nothing. */
type EchoSettlement =
  | Readonly<{ kind: "pin"; block: BlockId }>
  | Readonly<{ kind: "mint"; files: readonly Readonly<{ path: string; block: BlockId }>[] }>
  | Readonly<{ kind: "unbacked"; claim: Readonly<{ block: string; missing: readonly string[] }> }>

export class SettleWords {
  private readonly deps: WordsDeps

  constructor(deps: WordsDeps) {
    this.deps = deps
  }

  /** Settlement reads the world through the Step's ONE captured view
   * (§12): an echo resolves against what this Step can lawfully see, never
   * a second fresh snapshot taken mid-settlement. */
  async settle(view: StepView, pieces: readonly DecodedPiece[]): Promise<SettledWords> {
    const parts: MessagePart[] = []
    const blocks: Block[] = []
    /** Files that declared a path: one tree, standing at the place the
     * first of them was written. */
    const treeFiles: { path: string; block: BlockId }[] = []
    /** The text this pass AUTHORED per file, for the completeness check: a
     * file that arrived as an existing block is not re-read. */
    const authored: { path: string; text: string }[] = []
    const misdeclared: string[] = []
    const unreadable: UnreadableFence[] = []
    const empty: { path: string; named?: string }[] = []
    const lonely: string[] = []
    const unbacked: { block: string; missing: readonly string[] }[] = []
    let treeAt: number | undefined

    const land = async (bytes: Bytes, mediaType: string): Promise<void> => {
      const descriptor = await this.deps.storeBlob(bytes, mediaType)
      blocks.push(descriptor)
      parts.push({ kind: "block", block: descriptor.id })
    }

    for (const piece of pieces) {
      if (piece.kind !== "text") {
        await land(piece.bytes, piece.mediaType)
        continue
      }
      for (const run of splitWrittenScreens(piece.text)) {
        if (run.kind === "interface") {
          // The fence's source stays words exactly as written; the ONE walk
          // that found it also judges its promise — a declared interface
          // whose body is not valid JSON is a finding of this translation,
          // and a second scanner of the same fences once meant the finder
          // and the judge could disagree on where an interface stood.
          parts.push({ kind: "text", text: this.deps.clean(run.source) })
          try {
            JSON.parse(run.body)
          } catch (error) {
            unreadable.push({ declared: run.declared, reason: error instanceof Error ? error.message : String(error) })
          }
          continue
        }
        if (run.kind !== "screen") {
          const text = this.deps.clean(run.kind === "text" ? run.text : run.source)
          if (run.kind === "opening") {
            parts.push({ kind: "text", text })
            continue
          }
          // The machine's own announcement, echoed as words: the model is
          // re-performing the act its window showed it (§13). A standing
          // referent is pinned, real file pins mint their tree, and a
          // claim naming nothing keeps its words — the author is told
          // once the message lands, never left with a blessed dead
          // address.
          let buffered = text
          let searchFrom = 0
          for (;;) {
            const found = findEchoedProjection(buffered.slice(searchFrom))
            if (found === undefined) break
            const start = searchFrom + found.start
            const end = searchFrom + found.end
            const resolved = await this.resolveEcho(view, found.echo)
            if (resolved.kind === "unbacked") {
              unbacked.push(resolved.claim)
              searchFrom = end + 1
              continue
            }
            const before = buffered.slice(0, start)
            if (before !== "") parts.push({ kind: "text", text: before })
            if (resolved.kind === "pin") {
              parts.push({ kind: "block", block: resolved.block })
            } else {
              treeAt ??= parts.length
              treeFiles.push(...resolved.files)
            }
            buffered = buffered.slice(end + (buffered[end] === "\n" ? 1 : 0))
            searchFrom = 0
          }
          if (buffered !== "") parts.push({ kind: "text", text: buffered })
          continue
        }
        // The declaration decides the lane and nothing else — but bytes
        // that read as an envelope are almost certainly a card written in
        // a page's fence, and the author is the only one who can tell.
        if (looksLikeInterface(run.html)) misdeclared.push(run.path ?? "the page")
        const bytes = utf8.encode(this.deps.clean(run.html))
        if (run.path === undefined) {
          // A pathless fence naming a block IS a pin of that block: the
          // screen already exists, and what the author named is never
          // dropped. A live tape wrote exactly this form and the dropped
          // naming left an empty body to settle as a ZERO-BYTE page.
          if (run.at !== undefined) {
            parts.push({ kind: "block", block: run.at as BlockId })
            continue
          }
          if (bytes.byteLength === 0) {
            empty.push({ path: "the page", ...(run.unreadableAt === undefined ? {} : { named: run.unreadableAt }) })
            continue
          }
          // A lone page's relative references load nothing — there is no
          // directory around one file. Known here, told here, instead of a
          // broken screen and a runtime fault round-trip.
          for (const missing of danglingReferences([{ path: "index.html", text: run.html }], new Set(["index.html"]))) {
            if (!lonely.includes(missing.target)) lonely.push(missing.target)
          }
          await land(bytes, run.mediaType)
          continue
        }
        treeAt ??= parts.length
        if (run.at !== undefined) {
          treeFiles.push({ path: run.path, block: run.at as BlockId })
          continue
        }
        // A FILE WITH NO BYTES AND NO SOURCE IS NOT A FILE. The one reason
        // to write an empty body is to name a block that already holds
        // them, so an empty one means that naming did not arrive — and a
        // live tape shipped the result as a screen: a zero-byte page, in a
        // tree, opened in the pane, with nobody told anything. Storing
        // it would be an empty success.
        if (bytes.byteLength === 0) {
          empty.push({ path: run.path, ...(run.unreadableAt === undefined ? {} : { named: run.unreadableAt }) })
          continue
        }
        const descriptor = await this.deps.storeBlob(bytes, run.mediaType)
        blocks.push(descriptor)
        treeFiles.push({ path: run.path, block: descriptor.id })
        authored.push({ path: run.path, text: run.html })
      }
    }

    const dangling = danglingReferences(authored, new Set(treeFiles.map((file) => file.path)))
    if (treeFiles.length > 0 && treeAt !== undefined) {
      const manifest = messageBlock(treePayload(treeFiles) as never, machineProvenance("tree"), undefined)
      blocks.push(manifest)
      parts.splice(treeAt, 0, { kind: "block", block: manifest.id })
    }
    return { parts, blocks, unreadable, dangling, misdeclared, empty, lonely, unbacked }
  }

  /**
   * What an echoed announcement actually names, against the graph. The
   * ids inside an echo are addresses the machine itself handed out, so a
   * standing block is the author's true referent; a manifest that stands
   * is pinned as-is, file pins that all stand mint the tree the line
   * describes — the record then holds the TRUE manifest, not the claim —
   * and a claim naming nothing is refused where it was made.
   */
  private async resolveEcho(view: StepView, echo: EchoedProjection): Promise<EchoSettlement> {
    if (echo.kind === "blob") {
      const held = await view.getBlock(echo.block as BlockId)
      if (held !== undefined && held.type === BLOB_TYPE) return { kind: "pin", block: echo.block as BlockId }
      return { kind: "unbacked", claim: { block: echo.block, missing: [echo.block] } }
    }
    const manifest = await view.getBlock(echo.block as BlockId)
    if (manifest !== undefined && manifest.type === MESSAGE_TYPE && readTree(manifest.payload) !== undefined) {
      return { kind: "pin", block: echo.block as BlockId }
    }
    const missing: string[] = []
    for (const file of echo.files) {
      const held = await view.getBlock(file.block as BlockId)
      if (held === undefined || held.type !== BLOB_TYPE) missing.push(file.block)
    }
    if (echo.files.length > 0 && missing.length === 0) {
      return { kind: "mint", files: echo.files.map((file) => ({ path: file.path, block: file.block as BlockId })) }
    }
    return { kind: "unbacked", claim: { block: echo.block, missing: missing.length > 0 ? missing : [echo.block] } }
  }

  /**
   * Tell the author what could not stand, as ordinary input: the next
   * window holds the fault beside the message that carried it, and it
   * names the mending act. Nothing is repaired here — a reader that
   * guesses at broken syntax is a wall a model climbs, not a law it can
   * read.
   */
  async report(head: HeadName, assistant: BlockId, settled: SettledWords): Promise<void> {
    if (settled.unreadable.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "interface_unreadable",
          detail: {
            fences: settled.unreadable.map((fault) => ({ declared: fault.declared, parser: fault.reason })),
            observed: "the surface drew nothing for it; your words about that interface stand alone",
            mend: "write the interface again in one fenced block of valid JSON",
          },
        },
      })
    }
    if (settled.misdeclared.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "screen_is_an_interface",
          detail: {
            files: settled.misdeclared,
            observed:
              "it settled as a page, because the fence declared one — so the pane shows that JSON as the page's own text",
            mend: "an interface goes in a fence declared for one (```json screen); a page's fence is for the document itself",
          },
        },
      })
    }
    if (settled.empty.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "screen_file_empty",
          detail: {
            files: settled.empty.map((one) => ({
              path: one.path,
              ...(one.named === undefined ? {} : { named: one.named }),
            })),
            observed: "nothing was written for them: they are not in the tree, and no bytes stand behind them",
            mend: "put the bytes in the fence, or name the block that already holds them — at=sha256:<64 hex digits>, the id exactly as the machine gave it to you; a file that exists only in the workspace is imported first, never retyped",
          },
        },
      })
    }
    if (settled.lonely.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "screen_references_siblings",
          detail: {
            references: settled.lonely,
            observed:
              "this screen settled as ONE self-contained file: it has no directory, and these relative paths will load nothing",
            mend: "ship the files as one TREE — a marked fence per file with its path (```js screen path=game.js), bytes already in the graph taking their place with at=<block id>; files standing in the WORKSPACE import as one tree in one call, never retyped; index.html is the entry",
          },
        },
      })
    }
    if (settled.unbacked.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "screen_claim_unbacked",
          detail: {
            claims: settled.unbacked.map((claim) => ({ block: claim.block, missing: claim.missing })),
            observed:
              "these lines are the machine's own announcement of an already-settled screen; written as words they deliver nothing, and the blocks they name are not in the graph",
            mend: "deliver the screen itself with marked fences — the bytes in the fence (```html screen path=index.html), or path=<name> at=<block id> for bytes already in the graph, the id exactly as the machine gave it",
          },
        },
      })
    }
    if (settled.dangling.length > 0) {
      await this.tell(head, {
        screen: { block: assistant },
        fault: {
          code: "tree_incomplete",
          detail: {
            missing: settled.dangling.map((one) => ({ in: one.from, references: one.target })),
            observed: "the tree settled with the files it holds; what it names is not in it and will not load",
            mend: "write the missing files into the same tree (```<language> screen path=<path>); bytes already in the graph take their place with at=<block>; a file standing in the WORKSPACE is imported (a directory imports as one tree in one call) and then pinned — never retyped: a live tape retyped an 11.8 KB file and delivered 11.0 KB",
          },
        },
      })
    }
  }

  private async tell(head: HeadName, value: JsonValue): Promise<void> {
    const report = messageBlock(
      { role: "user", parts: [{ kind: "json", value }] },
      machineProvenance("screen"),
      undefined,
    )
    await this.deps.records.commit({
      blocks: [report],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: head, blocks: [report.id] }],
    })
  }
}
