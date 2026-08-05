import { argsOf, grants, opens, tryParse } from './aci/readers.ts'
import { glimpse } from './aci/window.ts'
import type { Hash } from './block.ts'
import type { Budgets } from './budgets.ts'
import { fault } from './fault.ts'
import { binding, birthOf, closes, code, foldImage, imageAt, resolve, resolveAt, type Table } from './image.ts'
import type { Args } from './ports.ts'
import { Branch, type Tape } from './tape.ts'

/**
 * The birth of a line — the detached call (§6). This module hides ONE
 * decision: how a spawn's word becomes a living line — the naming policy
 * (a taken or reserved name qualifies with the site, never faults; a
 * closed name re-binds as its next incarnation), the deliver contract,
 * the charitable opening (argsOf — a bare string IS the ask), and the
 * birth equipment (the system cell landing IS the birth, granted cells
 * ride as addresses so re-binding upgrades a living agent). Invariant:
 * the birth is tape content end to end — no register, no table — and
 * resolution runs against the caller's own image, so spawning amplifies
 * no authority.
 */

/** Actors the port reserves (§7) — never a spawned line's name. */
const RESERVED = new Set(['core', 'port', 'user'])

export type SpawnDeps = {
  tape: Tape
  budgets: Budgets
  /** Whether the machine steps this line — the lines-budget count reads it. */
  stepped(name: string): boolean
  /**
   * The process organ's door, stated as this module's own requirement —
   * never a reach into the organ's type: birth depends on runs, runs
   * depends on the birth reader (bornTo), and the dependency arrow must
   * point one way even for types.
   */
  runs: {
    /** Room for one more detached run — checked before any register is touched. */
    admit(): void
    /** Launch a detached run: register, birth ref, open — in that order. Returns the OS identity AND the peripheral's own statement of how args were delivered — the birth ack states both. */
    launch(r: {
      name: string
      given: string
      script: string
      args: Args
      caller: Branch
      site: Hash
      by: string
      stream?: boolean
      /** What the address resolved to — the birth ref's set-time pin (P2). */
      code?: Hash
    }): { pid?: number; how?: string }
  }
  /** Wake the born line — its opening input earns the first turn. */
  wake(name: string): void
  /**
   * The revision seam at the run: the NOTE when the bytes' peripheral
   * source moved on since their ingest — the ack cannot state it without
   * this, and a spawn of stale bytes said nothing at all (the tg-bridge
   * tape: bridge.py edited after ingest, both spawns ran the pre-edit
   * script, and the session died probing for a file it could never write).
   */
  fresh(at: Hash): Promise<string>
  /**
   * The peripheral fallback — the same landing sys_in does, fused into
   * the spawn: an address the tape does not hold may name a FILE, and
   * "spawn the file I just wrote" is every model's first prior (three
   * tapes in a row opened with this exact fault). A peripheral address
   * is the machine's own concept — opaque, the peripheral's affair —
   * so the charity is agnostic: no userland tool's schema is read, the
   * bytes land as a data block wearing `from` (provenance, the revision
   * seam's anchor) BEFORE anything runs, and the tape stays the truth
   * of what ran. Undefined when the peripheral holds nothing readable.
   */
  ingest(from: string, onto: Branch, by: string): Promise<{ hash: Hash; size: number } | undefined>
}

/**
 * The deliver word as a SITE spoke it — the one reader of the birth
 * certificate's routing half. Only a sys_spawn site carries the word: a
 * degraded call's site holds the TOOL's args, where a parameter named
 * "deliver" is the tool's business and must never hijack the delivery.
 * route() reads it at every delivery, bornTo re-arms the stream by it —
 * three inline dialects of this read once stood, one drift from a
 * delivery and a resume disagreeing on where a reply lands.
 */
export const deliverAt = (tape: Tape, site: Hash): string | undefined => {
  const call = tape.get(site)
  const p = call?.payload as { name?: unknown; args?: unknown } | undefined
  if (p?.name !== 'sys_spawn') return undefined
  const a = tryParse(String(p.args ?? '')) as Record<string, unknown> | string | null
  const d = a && typeof a === 'object' && !Array.isArray(a) ? a.deliver : undefined
  return typeof d === 'string' ? d : undefined
}

/** NAMING a target ("here" included) is the stream opt-in; "none" and omitted stay quiet. */
export const streams = (word: string | undefined): boolean =>
  word !== undefined && word !== 'none'

/**
 * The birth ref's set-time pin: what the spawn's address resolved to at
 * the birth — the merge's second parent, the same pin every set block
 * carries. It speaks when the address never resolves on the tape at all:
 * a peripheral path ingested at the spawn is no tape address, and
 * without the pin a resume of the path-born line would declare "text is
 * gone" over bytes sitting one block above its own site.
 */
const birthPin = (tape: Tape, site: Hash): Hash | undefined => {
  for (let i = tape.blocks.length - 1; i >= 0; i--) {
    const b = tape.blocks[i]!
    if (b.type !== 'ref' || String((b.payload as { at?: unknown } | null)?.at ?? '') !== site) continue
    if (b.parents[1] && tape.get(b.parents[1])) return b.parents[1]
  }
  return undefined
}

/**
 * What a site was born to run — THE one reader of a birth certificate.
 * A spawn call names an address in its args; a degraded call names its
 * tool; the table folded AT the site maps it, and the address resolves
 * AS OF the site (resolveAt) — never through today's binding: the birth
 * ref re-binds a line's name to the site itself and its death to its
 * finished words, so a today-lookup over a lived name answers the
 * biography, not the code (the bridge tape: resume declared "text is
 * gone" over a healthy script and killed the live poller). resume()
 * re-runs by this reader, and spawn walks here when its address names
 * a line that lived. An address that never resolves on the tape (a
 * peripheral path, ingested at the spawn) answers through the birth
 * ref's own pin.
 */
export function bornTo(
  tape: Tape,
  site: Hash,
): { given: string; args: Args; stream: boolean; proof?: string; at?: Hash; seal?: Hash } {
  const call = tape.get(site)
  const p = call?.payload as { name?: unknown; args?: unknown } | null
  let given: string
  let args: Args
  let stream = false
  let proof: string | undefined
  if (p?.name === 'sys_spawn') {
    const a = (tryParse(String(p.args ?? '{}')) ?? {}) as Record<string, unknown>
    given = String(a.at ?? '')
    // The SAME charitable reader the spawn ran (argsOf): a re-run opens
    // with the very args it was born to — and the same deliver word
    // (deliverAt) re-arms the stream. The proof covenant rides here too:
    // the birth certificate is its ONE home, read back at the death.
    args = argsOf(a.args)
    stream = streams(deliverAt(tape, site))
    proof = typeof a.proof === 'string' && a.proof ? a.proof : undefined
  } else {
    given = String(p?.name ?? '')
    args = argsOf(p?.args)
  }
  const t = foldImage(tape, site).tools
  const entry = t[given] ?? t[given.replace(/^tools\//, '')]
  const addr = String(entry?.at ?? given)
  const at = resolveAt(tape, addr, site) ?? birthPin(tape, site)
  const seal = entry?.from ?? binding(tape, addr, site) ?? at
  return { given, args, stream, proof, at, seal }
}

/**
 * Code is a PROCESS on its own line — settled output lands there, unseen
 * input feeds its stdin, the exit delivers and closes (§10). Prose is an
 * AGENT — a stepped line: born equipped, woken by its opening args,
 * alive until sys_kill.
 */
export async function spawn(
  d: SpawnDeps,
  args: Record<string, unknown>,
  caller: Branch,
  by: string,
  site: Hash,
  t: Table,
): Promise<string> {
  const { tape } = d
  // A systool takes addresses and asks nothing about what lies there: a
  // cell key spawns what its cell attaches, and any durable name or
  // hash spawns the block it names — no cell needed first.
  const given = String(args.at ?? '')
  // The table speaks bare names; the cells that declared them wear the
  // "tools/" prefix — and a model reaches for the very string it just
  // sys_set (the fresh-boot tape: spawn at "tools/tg_bridge" faulted
  // "empty" over a living cell). The same charity the grants carry.
  const entry = t[given] ?? t[given.replace(/^tools\//, '')]
  const addr = String(entry?.at ?? given)
  let at = resolve(tape, addr, caller.tip)
  // THE PERIPHERAL FALLBACK: "spawn the file I just wrote" is every
  // model's first prior — three tapes in a row opened with the same
  // fault and the same three-call mend. An address the tape does not
  // hold is read as a peripheral one: the bytes land as a data block
  // FIRST (the sys_in act, from-stamped — a spawn runs TAPE bytes,
  // always), and re-spawning the path after an edit ingests the
  // revision, so the stale-bytes seam never opens on this flow. The
  // tape's own namespace wins: only a resolve miss reaches here.
  let ingested = ''
  if (!at) {
    const got = await d.ingest(given, caller, by)
    if (got && got.size > 0) {
      at = got.hash
      ingested = ` — its ${got.size} bytes landed on the tape first (the block is what runs; re-spawning "${given}" after an edit ingests the revision, a bare sys_ref names it)`
    } else if (got)
      fault(`"${given}" ingested empty — 0 bytes on the peripheral; nothing to run`)
  }
  // The fault names the mending act: with the peripheral fallback in
  // place it fires only when NEITHER world holds the address.
  if (!at)
    fault(
      `nothing at "${given}" to spawn — not a cell key, a durable name, or a block hash on the tape, ` +
        'and the peripheral loads no file there (a relative path resolves in the workshop). ' +
        `sys_in(from: "…") brings peripheral bytes in by hand; a bare sys_ref names them.`,
    )
  // The seal: a table entry anchors at its declaring cell; a bare name
  // anchors at the ref block that bound it — either binding is the birth
  // certificate the equipment folds back from. Bounded by the site: a
  // ref a concurrent line lands a moment later must not become this
  // birth's certificate.
  let seal = entry?.from ?? binding(tape, addr, site)
  // THE NAME OF A LINE ANSWERS ITS BIOGRAPHY, NEVER ITS CODE: the birth
  // ref binds it to its own SITE, a live head to its newest block, the
  // closing ref to its finished words — and a spawn resolving any of
  // these ran garbage acked as success (the bridge tape: a respawn
  // after kill ran the line's LAST WORDS as an agent prompt, and a
  // second spawn over the live name ran its head block). A spawn at a
  // lived name asks for the next INCARNATION: what the line was born
  // to — the birth site's own address, read by the one reader resume()
  // re-runs by. A deliberate re-bind still wins: sys_ref refuses live
  // names, and a fresh ref laid after death is neither a closing nor a
  // site — the lawful amendment stays the newest word.
  if (!entry) {
    const bref = binding(tape, addr)
    const rb = bref ? tape.get(bref) : undefined
    const rbAt = rb ? String((rb.payload as { at?: unknown }).at ?? '') : ''
    const lived =
      tape.heads.has(addr) || (rb && (closes(rb) === addr || tape.get(rbAt)?.type === 'call'))
    if (lived) {
      const cert = birthOf(tape, addr)
      const born = cert ? bornTo(tape, cert) : undefined
      if (!born?.at)
        fault(
          `"${given}" names a line, and its birth no longer resolves to a text — ` +
            `sys_ref "${given}" to a text block (sys_in brings a file in), then spawn it again`,
        )
      at = born.at
      seal = born.seal
    }
  }
  const img = imageAt(tape, at, seal ?? at)
  if (!img.text) fault(`the text at "${given}" is empty — nothing to run`)
  const script = code(img.text)
  // Naming reads the caller's INTENT, never faults on a taken name:
  // models reuse memorable names, and a refusal whose recovery is
  // mechanical (add a suffix) is a refusal the machine absorbs. Only a
  // LIVING line's name is untouchable — a head moves by its line's own
  // steps alone — and is qualified with the site, always fresh. The
  // durable name of a CLOSED line re-binds by the birth ref: re-binding
  // upgrades, the same law every ref lives by — a respawn under its own
  // name IS that name's next incarnation, not a stranger with a suffix.
  const asked =
    typeof args.name === 'string' && args.name ? args.name : `${given}@${site.slice(0, 12)}`
  const name =
    tape.heads.has(asked) || RESERVED.has(asked) ? `${asked}@${site.slice(0, 12)}` : asked
  // A qualified name STATES ITS CAUSE — the living holder: silently
  // renamed, the spawner believes the old line dead and stacks a second
  // run against the first's port and state (the twin-bridge tape: a
  // mis-parsing bridge stayed alive holding :8765, the fresh spawn
  // qualified without a word, died on "Address already in use", and the
  // model explained the corpse with PID-namespace fiction while the
  // broken twin answered its probes).
  const renamed =
    name === asked
      ? ''
      : RESERVED.has(asked)
        ? ` (the name "${asked}" is reserved wiring — this run wears the qualified name)`
        : ` (the name "${asked}" is a LIVING line, untouchable while it runs — this fresh run wears the qualified name; sys_kill("${asked}") ends the live holder first if this is its replacement)`
  const deliver =
    args.deliver == null
      ? undefined
      : args.deliver === 'none'
        ? 'none'
        : args.deliver === 'here'
          ? 'here'
          : tape.heads.has(String(args.deliver))
            ? String(args.deliver)
            : fault(
                `deliver must be "none", "here", or a living line's name — no line is named "${args.deliver}". Omitted, a process delivers only its stdin answers, first words, and exit; NAMING a target ("here" included) streams every settled output there`,
              )
  // The stream opt-in: NAMING a target is subscribing it — every settled
  // chunk of the process delivers there (a pushing daemon's frames are
  // mail); omitted keeps the quiet default a build wants.
  const stream = streams(deliver)
  // THE mail reader for args (argsOf): an object opens as named args, a
  // bare string IS the opening words, an array is positional — the shape
  // models reach for first ("args": "the task itself") once silently
  // dropped to {} and the born agent woke to an empty ask.
  const opening = argsOf(args.args)
  // THE PROOF COVENANT: the spawner may hand the callee its FINISH LINE
  // — an address the machine itself runs when the line closes (§V). Read
  // here only to be STATED: the covenant's one home is this very call's
  // args — the birth certificate bornTo reads back at the death —
  // because "done" is a claim, and the claim's check belongs to the
  // moment it is made: the closing, never the birth.
  const proof = typeof args.proof === 'string' && args.proof ? args.proof : undefined
  // THE ATOMIC GRANT: tools named ON the spawn are handed from the
  // caller's OWN table — you can only grant what you hold, so spawning
  // still amplifies no authority. The equip-then-bind ritual stays lawful
  // for standing agents, but it is racy in a live machine — any delivery
  // landing between the cells and the binding is foreign input that cuts
  // the span, and a grant laid after the binding is sealed out until a
  // re-bind (the tg-bridge tape: four spawns in a row born "with no
  // tools" while the grants stood one block too late). One gesture, one
  // birth, the table stated in the ack — never assembled by timing.
  // THE grant-list reader (grants, aci/readers.ts) parses every shape a
  // model says the list in; the lookup stays here, with the act it arms:
  // you can only grant what you hold, and the table speaks bare names —
  // "tools/<name>" is the same charity the spawn address gets.
  const granted: Array<[string, (typeof t)[string]]> = []
  for (const g of grants(args.tools)) {
    const n = g.startsWith('tools/') ? g.slice('tools/'.length) : g
    const e = t[n]
    if (!e)
      fault(
        `nothing to hand: no tool named "${n}" in your own table — you can only grant what you hold. Callable here: ${
          Object.keys(t).join(', ') || '(none)'
        }`,
      )
    granted.push([n, e])
  }
  const routed =
    deliver === 'none'
      ? 'it delivers nowhere — read it by name when you need it'
      : deliver && deliver !== 'here'
        ? `each reply lands on "${deliver}" as a message`
        : 'each reply arrives here as a message that wakes this line'
  // The revision seam, stated at the RUN: the sys_in ack notes it at the
  // next ingest, but the doomed path never ingests again — it edits, then
  // spawns; the birth ack is the last look before the stale bytes act.
  const seam = await d.fresh(at)

  if (script) {
    d.runs.admit()
    const opened = d.runs.launch({ name, given, script, args: opening, caller, site, by, stream, code: at })
    // A process runs code, not a table — a tools grant on it is a category
    // slip the ack states instead of silently absorbing: the spawner must
    // not believe an equipment that cannot exist. A proof on a process is
    // the same slip: its exit already IS the machine-run verdict.
    const slipped =
      (granted.length
        ? ` (tools were NOT granted — a process runs code, not a table; a secret it needs stands in its environment as $NAME)`
        : '') +
      (proof ? ' (the proof was NOT armed — a process needs none: its exit already is the machine-run verdict)' : '')
    // The OS identity, stated at the birth: the peripheral runs the
    // script under the RUN's name, so an outside ps by the source
    // filename meets nothing — a model once read that empty answer as
    // death and launched a rogue second poller (the 409 tape).
    const osid = opened.pid
      ? ` (OS pid ${opened.pid} — its argv wears the name "${name}", never the source file's; sys_kill("${name}") is its lawful end)`
      : ''
    // The opening, stated at the BIRTH in the peripheral's own words
    // (Pipe.how — the one spelling the died fault also quotes): "no args
    // arrived" belongs to the ack the spawner reads NOW, not to the
    // corpse it reads later (the argless-spawn tape: three identical
    // spawns each omitting args, each learning it only from exit 2).
    const opening_ = opened.how ? `; ${opened.how}` : ''
    return `spawned "${name}"${renamed} from ${glimpse(tape, at)}${ingested} — a process on the peripheral, on its own line${osid}${slipped}${opening_}; sys_read("${name}") watches it; sys_out(at, to: "${name}") writes into its stdin; ${
      deliver === 'none'
        ? 'it delivers nowhere — read it by name when you need it'
        : stream && deliver !== 'here'
          ? `EVERY settled output and its exit land on "${deliver}" as messages`
          : stream
            ? 'EVERY settled output and its exit arrive here as messages that wake this line'
            : 'its answers to stdin writes, its first words, and its exit arrive here as messages (deliver: "here" would stream every settled output)'
    }; the exit closes the line${seam}`
  }

  const steppedNow = [...tape.heads.keys()].filter((n) => d.stepped(n)).length
  if (steppedNow >= d.budgets.lines)
    fault(
      `the machine already steps ${steppedNow} lines — sys_kill one, or serve the need from a living line`,
    )
  // The birth, all of it tape content: the birth ref, then the
  // genesis-pattern equipment — the law and the granted cells land ON
  // the new line as cells carrying ADDRESSES, so re-binding a name
  // upgrades the agent the way it upgrades any tool. The system cell
  // merges its resolution as the set-time pin — and the system cell IS
  // what makes the line stepped: the same gesture that births the root.
  const line = new Branch(tape, site, name)
  // The birth ref carries the set-time pin (P2 = what resolved): the
  // certificate must answer even for an address the tape never holds —
  // a peripheral path ingested at this very spawn (bornTo's birthPin).
  caller.merge('ref', { name, at: site }, by, at)
  line.merge('set', { key: `system/${name}`, at: addr }, by, at)
  for (const [tn, e] of Object.entries(img.tools)) {
    if (e.value == null && e.at == null) continue // a bare pair would read as a clearing
    const cell: Record<string, unknown> = { key: `tools/${tn}`, value: e.value ?? null }
    if (e.at != null) cell.at = e.at
    line.append('set', cell, by)
  }
  // The spawn-time grants land the same way the sealed equipment does —
  // cells on the new line — but as REFERENCES through the caller's own
  // key, pinned at the declaring cell: the one resolver reads the
  // caller's cell through the fork, and the pin still speaks when the
  // address does not resolve on this chain (a table seeded off-chain).
  // A name the sealed span already equips is the agent's own and stands.
  for (const [tn, e] of granted) {
    if (tn in img.tools) continue
    if (e.from) line.merge('set', { key: `tools/${tn}`, value: null, at: `tools/${tn}` }, by, e.from)
    else {
      const cell: Record<string, unknown> = { key: `tools/${tn}`, value: e.value ?? null }
      if (e.at != null) cell.at = e.at
      line.append('set', cell, by)
    }
  }
  // The opening message is the first INPUT: it earns the first turn —
  // spawn runs the agent now, and waiting is what comes after. An EMPTY
  // ask never lands as "{}": that block is a LIE — a user message that
  // says nothing — and the born line's first turn answers the lie ("it
  // looks like you've sent an empty message", three times on the bridge
  // tape, each noise delivered to the route). The truth of an argless
  // spawn is the birth itself, so the opening states it; a birth
  // without a first turn is not an option — an agent whose law IS the
  // task would stand inert until nudged, the stall class the envelope
  // law exists to kill.
  const said = opens(opening)
  line.append(
    'user',
    said ?? '[born with no opening words — the standing law is the ask; input landing here wakes this line]',
    by,
  )
  d.wake(name)
  const equipped = [...new Set([...Object.keys(img.tools), ...granted.map(([n]) => n)])]
  // The ack names the table AND, when it is empty, the mending act: four
  // spawns in a row once read "with no tools" with no way said to fix it.
  const manifest = equipped.length
    ? ` with tools: ${equipped.join(', ')}`
    : ' with no tools — only itself; tools: ["bash", …] on the spawn hands it yours from your own table'
  // The covenant is stated at the birth — the one ack the spawner reads —
  // so an armed check is never a surprise verdict from nowhere.
  const covenant = proof
    ? `; its proof is armed: at its death the machine runs "${proof}" — code judges by its exit, prose is born a judge — and the verdict delivers where its replies do`
    : ''
  return `spawned agent "${name}"${renamed} from ${glimpse(tape, at)}${ingested}${manifest} — a line this machine steps: any block landing on it wakes it (a reply, sys_out(at, to: "${name}"), a spawn delivering there); ${routed}; it lives until sys_kill("${name}") — or its own bare sys_kill${covenant}${seam}`
}
