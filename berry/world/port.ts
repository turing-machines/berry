import type { Hash } from "../tape/hash.ts"
import { isHash, isJsonRecord } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import { contentOfBody, draftOf } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import { entriesOf } from "../tape/tree.ts"
import type { Processor } from "../processor/processor.ts"
import type { Registers } from "../processor/registers.ts"
import { commit } from "../processor/registers.ts"
import type { Handlers } from "../processor/tools.ts"
import { DECLARATIONS } from "../processor/tools.ts"
import type { Clock } from "./clock.ts"
import { timestamped } from "./clock.ts"

/**
 * THE PORT — the world's hand on one computation. It holds the
 * computation's register file between runs (the machine's one mutable cell
 * beside the durable root) and is the world's one way of speaking onto the
 * chain. A delivered input is an EVENT: it leads with the head it arrived
 * after and carries the clock's reading as its leading { at } (the port is
 * the hand nearest the local world's event). The write is the activation:
 * an idle port appends and runs; while a run holds the chain the loop is
 * its one writer (W), so the port hands the words to the loop's inbox and
 * the loop appends them before its next step. The register file mirrors
 * every head write of the run as it happens — a calling output stands on
 * the page while its handler runs. The operator's cut aborts the run's
 * signal; the loop records the cut and the port runs on if words wait.
 *
 * POWER-ON is the reset vector — one fixed rule, no policy: read the
 * durable root; a root restores its line (the register file off the
 * head, GET along the chain); no root loads the boot block — the genesis
 * the image dictates, or the BARE genesis when no image was given — and
 * makes it the root; a root whose line was born under ANOTHER image loads
 * the boot block again (a changed image is a boot, not a resume), the new
 * genesis naming the head of the line that ran before, so that chain
 * stays one load away. The model is never called at power-on: the write is
 * the activation.
 */
/** THE BOOT BLOCK — the genesis's layout, written and read here alone:
 * the declaration (the system text), then ONE json part naming the roles
 * of what the line is born holding — `{ image?, previous?, tools }`: the
 * image's root when the machine starts from a closure, the previous head
 * on a rebirth, and `tools` — the declarations record the processor adds
 * at genesis (tools.ts: the words the model may call, as it sees them —
 * the device table in memory) — and the same names as block parts (the
 * edges; the window spells the json's names as addresses). The roles are
 * SAID, never read off a position: a line born under an image and started
 * again with none, or born bare and started under an image, reads its own
 * birth right; changed declarations are a changed birth too. THE TOP FRAME
 * IS ITS OWN DECLARATION: the boot block carries the declaration's words
 * (the port copies `system.md` of the image into it), where a closed call
 * NAMES its declaration by address — no asymmetry of law, one of
 * composition: the top activation's declaration is the machine's own
 * statement at power-on (a record of provenance processor, the genesis,
 * standing even when no image exists — the bare genesis), the call's is
 * an existing record the caller reuses; both are "the projection of the
 * record the frame names", the top frame naming itself (tag = genesis). The machine starts from a CLOSURE when one was given — the
 * image, already on the tape (the closure entered by the import law) — or
 * from the bare genesis when none was: no image, an empty declaration,
 * the processor's own words alone. The declaration is what the image's
 * root names `system.md` (a tree with that entry) — the one boot
 * convention — and nothing when the root names no such record; the system
 * text itself explains the names below it, the port writes no words of
 * its own. */
export type Boot = Readonly<{ system: string; image?: Hash }>

/** The name of the declaration at the image's root. */
export const DECLARATION_ENTRY = "system.md"

/** The boot block an image dictates: its root's `system.md` as the declaration, the root as the image. */
export const bootOf = (read: BlockReader, image?: Hash): Boot => {
  if (image === undefined) return { system: "" }
  const root = read(image)
  const named = root === undefined ? undefined : entriesOf(root.body)?.[DECLARATION_ENTRY]
  const declaration = named === undefined ? undefined : read(named)
  const system = declaration === undefined ? "" : contentOfBody(declaration.body).map((part) => (part.kind === "text" ? part.text : "")).join("")
  return { system, image }
}

const genesisOf = (boot: Boot, previous?: Hash): Content => {
  const roles: { [role: string]: Hash } = { ...(boot.image === undefined ? {} : { image: boot.image }), ...(previous === undefined ? {} : { previous }) }
  return [
    { kind: "text", text: boot.system },
    ...(Object.keys(roles).length === 0 ? [] : [{ kind: "json" as const, value: roles }]),
    ...Object.values(roles).map((block) => ({ kind: "block" as const, block })),
  ]
}

/** What a line was born holding: the roles its genesis says — the image and the declarations (`tools`); none of either for a
 * bare genesis of a bare processor. A line stands (restored) when it was born under the very image AND the very declarations
 * the power-on holds; otherwise — a changed image, changed declarations — it is born again, naming the previous head. */
const bornUnder = (read: BlockReader, tag: Hash): Readonly<{ image?: Hash; tools?: Hash }> => {
  const genesis = read(tag)
  const roles = genesis === undefined ? undefined : contentOfBody(genesis.body).find((part) => part.kind === "json")
  const said = roles?.kind === "json" && isJsonRecord(roles.value) ? roles.value : {}
  const image = said["image"]
  const tools = said[DECLARATIONS]
  return { ...(isHash(image) ? { image } : {}), ...(isHash(tools) ? { tools } : {}) }
}

export type PortDeps = Readonly<{
  /** the one computation's processor — its tape and its durable root are read through it */
  processor: Processor
  handlers: Handlers
  budget: number
  /** the boot block this power-on reads: the image's dictate, or the bare genesis */
  boot: Boot
  clock?: Clock
  /** A run that threw past the loop's own handler — a bug, not a step's exception; the composition hears it (the head stands where the ref last saw it). */
  onFault?: (error: unknown) => void
}>

export class Port {
  readonly #deps: PortDeps
  #registers: Registers
  #running: AbortController | undefined
  #inbox: ((head: Hash) => Draft)[] = []
  #idle: (() => void)[] = []
  /** how power-on went: a line born (from the image, or bare), restored from the root, or reborn over a changed image or changed declarations */
  readonly boot: "born" | "restored" | "reborn"

  constructor(deps: PortDeps) {
    this.#deps = deps
    const { processor, boot } = deps
    const root = processor.ref.read()
    // a root the tape does not read is no root (a foreign or outdated name): the machine is born, not wedged
    const restored = root === undefined || processor.deps.tape.read(root) === undefined ? undefined : processor.restore(root)
    if (restored === undefined) {
      this.boot = "born"
      this.#registers = processor.genesis(genesisOf(boot))
    } else if (bornUnder(processor.deps.tape.read, restored.tag).image === boot.image && bornUnder(processor.deps.tape.read, restored.tag).tools === processor.declarations) {
      this.boot = "restored"
      this.#registers = restored
    } else {
      this.boot = "reborn"
      this.#registers = processor.genesis(genesisOf(boot, restored.head))
    }
    if (this.#registers.head !== root) processor.ref.write(this.#registers.head)
  }

  get registers(): Registers {
    return this.#registers
  }

  /** A run holds the chain. */
  get busy(): boolean {
    return this.#running !== undefined
  }

  /** Settles when no run holds the chain and no words wait. */
  whenIdle(): Promise<void> {
    return this.#running === undefined && this.#inbox.length === 0 ? Promise.resolve() : new Promise((done) => this.#idle.push(done))
  }

  /** Deliver the local world's input — the write is the activation. */
  deliver(content: Content): void {
    const stamped = timestamped(content, this.#deps.clock)
    this.#inbox.push((head) => draftOf({ kind: "input", content: stamped, tag: this.#registers.tag }, "world", head))
    if (this.#running === undefined) void this.#drain()
  }

  /** The console interrupt: cut the running turn — the run's signal
   * aborts; the loop records the cut on the head it ended. Nothing runs:
   * nothing to cut. */
  interrupt(): boolean {
    if (this.#running === undefined) return false
    this.#running.abort()
    return true
  }

  async #drain(): Promise<void> {
    while (this.#inbox.length > 0) {
      const controller = new AbortController()
      this.#running = controller
      try {
        for (const compose of this.#inbox.splice(0)) this.#registers = commit(this.#registers, this.#deps.processor.deps.tape.append(compose(this.#registers.head)))
        this.#deps.processor.ref.write(this.#registers.head) // the words stand before the run: a power loss keeps them
        this.#registers = await this.#deps.processor.run(this.#registers, {
          handlers: this.#deps.handlers,
          budget: this.#deps.budget,
          signal: controller.signal,
          inbox: () => this.#inbox.splice(0),
          onCommit: (registers) => void (this.#registers = registers), // the page reads the register file per commit, not per run
        })
      } catch (error) {
        this.#deps.onFault?.(error)
      } finally {
        this.#running = undefined
      }
    }
    for (const done of this.#idle.splice(0)) done()
  }
}
