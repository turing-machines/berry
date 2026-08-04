import type { Hash } from './block.ts'
import { fault } from './fault.ts'
import { binding, code, imageAt, resolve, type Table } from './image.ts'
import type { Runs } from './runs.ts'
import { Branch, type Tape } from './tape.ts'
import { argsOf, stringify, type Budgets } from './view.ts'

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
  /** The process organ's door: admit against the table, launch the run. */
  runs: Pick<Runs, 'admit' | 'launch'>
  /** Wake the born line — its opening input earns the first turn. */
  wake(name: string): void
}

/**
 * Code is a PROCESS on its own line — settled output lands there, unseen
 * input feeds its stdin, the exit delivers and closes (§10). Prose is an
 * AGENT — a stepped line: born equipped, woken by its opening args,
 * alive until sys_kill.
 */
export function spawn(
  d: SpawnDeps,
  args: Record<string, unknown>,
  caller: Branch,
  by: string,
  site: Hash,
  t: Table,
): string {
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
  const at = resolve(tape, addr, caller.tip)
  // The fault names the mending act: the address models reach for first
  // is a FILE they just wrote — a peripheral name, not a tape one — and
  // the way in has a fixed shape (the same clause sys_set and sys_ref
  // faults carry; this one's absence cost the tg-bridge tape a guess).
  if (!at)
    fault(
      `nothing at "${given}" to spawn — pass a cell key, a durable name, or a block hash. ` +
        `A file on the peripheral is not on the tape: sys_in(from: "${given}") brings it in, ` +
        'a bare sys_ref names it, then spawn that name.',
    )
  // The seal: a table entry anchors at its declaring cell; a bare name
  // anchors at the ref block that bound it — either binding is the birth
  // certificate the equipment folds back from. Bounded by the site: a
  // ref a concurrent line lands a moment later must not become this
  // birth's certificate.
  const seal = entry?.from ?? binding(tape, addr, site)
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
  const stream = deliver !== undefined && deliver !== 'none'
  // THE mail reader for args (argsOf): an object opens as named args, a
  // bare string IS the opening words, an array is positional — the shape
  // models reach for first ("args": "the task itself") once silently
  // dropped to {} and the born agent woke to an empty ask.
  const opening = argsOf(args.args)
  // THE ATOMIC GRANT: tools named ON the spawn are handed from the
  // caller's OWN table — you can only grant what you hold, so spawning
  // still amplifies no authority. The equip-then-bind ritual stays lawful
  // for standing agents, but it is racy in a live machine — any delivery
  // landing between the cells and the binding is foreign input that cuts
  // the span, and a grant laid after the binding is sealed out until a
  // re-bind (the tg-bridge tape: four spawns in a row born "with no
  // tools" while the grants stood one block too late). One gesture, one
  // birth, the table stated in the ack — never assembled by timing.
  const granted: Array<[string, (typeof t)[string]]> = []
  {
    const asked = args.tools
    const names =
      typeof asked === 'string'
        ? asked
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : Array.isArray(asked)
          ? asked.map((x) => String(x).trim()).filter(Boolean)
          : []
    for (const g of names) {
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
  }
  const routed =
    deliver === 'none'
      ? 'it delivers nowhere — read it by name when you need it'
      : deliver && deliver !== 'here'
        ? `each reply lands on "${deliver}" as a message`
        : 'each reply arrives here as a message that wakes this line'

  if (script) {
    d.runs.admit()
    d.runs.launch({ name, given, script, args: opening, caller, site, by, stream })
    // A process runs code, not a table — a tools grant on it is a category
    // slip the ack states instead of silently absorbing: the spawner must
    // not believe an equipment that cannot exist.
    const slipped = granted.length
      ? ` (tools were NOT granted — a process runs code, not a table; a secret it needs stands in its environment as $NAME)`
      : ''
    return `spawned "${name}" — a process on the peripheral, on its own line${slipped}; sys_read("${name}") watches it; sys_out(at, to: "${name}") writes into its stdin; ${
      deliver === 'none'
        ? 'it delivers nowhere — read it by name when you need it'
        : stream && deliver !== 'here'
          ? `EVERY settled output and its exit land on "${deliver}" as messages`
          : stream
            ? 'EVERY settled output and its exit arrive here as messages that wake this line'
            : 'its answers to stdin writes, its first words, and its exit arrive here as messages (deliver: "here" would stream every settled output)'
    }; the exit closes the line`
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
  caller.append('ref', { name, at: site }, by)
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
  // spawn runs the agent now, and waiting is what comes after.
  line.append('user', stringify(opening), by)
  d.wake(name)
  const equipped = [...new Set([...Object.keys(img.tools), ...granted.map(([n]) => n)])]
  // The ack names the table AND, when it is empty, the mending act: four
  // spawns in a row once read "with no tools" with no way said to fix it.
  const manifest = equipped.length
    ? ` with tools: ${equipped.join(', ')}`
    : ' with no tools — only itself; tools: ["bash", …] on the spawn hands it yours from your own table'
  return `spawned agent "${name}"${manifest} — a line this machine steps: any block landing on it wakes it (a reply, sys_out(at, to: "${name}"), a spawn delivering there); ${routed}; it lives until sys_kill("${name}") — or its own bare sys_kill`
}
