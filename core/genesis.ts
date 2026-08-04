import type { Block } from './block.ts'
import type { Branch } from './tape.ts'

/**
 * Genesis: what fills a fresh machine. The only thing baked into the
 * machine is the systool interfaces — the declarations of its own
 * operations. The machine merely opens the line at its reset vector (a
 * fixed name, like a CPU's boot address); boot lands the seed directory
 * — plain files anyone can edit — on that line through the machine's own
 * gestures, in this order:
 *
 *   1. IN — each seed text file crosses to the tape as a data block, a
 *      root line of its own: bytes in the blob store, the block a reference.
 *   2. REF — the durable name "text/<name>" binds to the block just
 *      brought in.
 *   3. SET — each cell is laid holding the NAME: a file with an interface
 *      beside it becomes "tools/<name>" {value, at: "text/<name>"}; a bare
 *      text under system/ becomes the thin cell "system/<name>"
 *      {at: "text/<name>"} — the standing text resolves through the name
 *      at every fold.
 *
 * So the first agent is born the way every agent is born — by cells
 * landing on its line, the system cell making it steppable — and no line
 * is special: the birth is readable on the tape, and the seed, not the
 * machine, decides who wakes to the first word.
 *
 * The name is the seam. Editing a seed file and restarting brings it in
 * again and re-binds; every cell holds the name and follows — the same late binding
 * every tool has. The core touches a name or a key only while every write
 * of it so far is the core's own: whatever anyone else has bound or set is
 * law, and boot never overrides it.
 */

/**
 * The systool interfaces: cells with no entry point — the machine itself is
 * the implementation, dispatched by key. Being cells, they are visible,
 * revocable, and equipped per agent by granting (one set naming the cell);
 * the core holds only the operations. The one seed that lives in code:
 * these declare the machine's own gestures, and the machine exists before
 * any disk is read.
 */
export const SYSTOOLS: Record<string, unknown> = {
  sys_ref: {
    description:
      'Bind a durable name to a block so it outlives the context window. Without "at", names the newest block you produced — your last message, or the data you just brought in.',
    params: {
      name: 'the durable name',
      at: 'optional: block hash or existing name; defaults to the newest block you produced',
    },
  },
  sys_read: {
    description:
      'Read any block on the tape by name or hash, however far outside the window. Long content comes in pages: continue with "from". Each block shows its parents — a result\'s second parent is the callee line it merged, walkable in turn. Reading a data block also brings its bytes back before your eyes, when your processor supports the modality.',
    params: {
      at: 'the address of a block: a durable name, a cell key (names its nearest set block), or the hash itself',
      depth: 'optional: how many ancestor blocks to include as well',
      from: 'optional: character offset to continue a long block from',
    },
  },
  sys_set: {
    description:
      'Set a key of your image to a value — one cell. Keys are paths: "tools/<name>" puts the name in your tool list — the value is the schema a caller sees, "at" attaches the address of what runs; "at" alone naming an existing tools cell is a GRANT — the new cell speaks through it, value and entry point alike (so sys_set("tools/bash", at: "tools/bash") hands your own cell to an agent); "at" alone on anything else is a bare link. "system/<key>" is standing text; "view/floor" grounds your window at the block its "at" names — older blocks leave the window yet stay readable. "secret/<NAME>" is the environment\'s door: the machine moves the value OFF the record before anything lands — the tape keeps only a mark counting the chars it scrubbed ([$NAME: 46 chars redacted]), $NAME stands in the environment of every call and every spawned process, and any window of the value redacts wherever it later appears; set it without a value to drop the secret. Any other key is inert on the tape. Set neither value nor "at" to clear the key.',
    params: {
      key: 'the path, e.g. "tools/<name>", "system/<key>", or "secret/<NAME>"',
      value: 'optional: the value — what a caller sees for tools, standing text for system, the secret itself for secret/ (it never lands; the tape keeps the mark)',
      at: 'optional: the address of what runs — a durable name follows its ref (re-binding changes what runs), a block hash pins that exact text. Never for secret/: a block on the tape is already public',
    },
  },
  sys_spawn: {
    description:
      "Run whatever lies at an address, detached: return at once. Text opening with #! is a PROCESS on its own line — args arrive the classical way, as `--key value` argv pairs (and stand in the environment too), its settled output lands on the line as blocks, sys_out(at, to: name) writes into its stdin, each settled answer to a write delivers as a message, and its exit delivers and closes the line (a one-shot command is simply a process that exits at once; a daemon is one that stays). Any other text is born as an AGENT: a named line this machine steps — the args land as its opening message and earn its first turn; each turn's final reply delivers as a message; between turns it WAITS, woken by any block landing on its line (sys_out(at, to: name), a spawn delivering there, a reply); it lives until sys_kill. Either way sys_read(name) watches the line live.",
    params: {
      at: 'the address of a block: a durable name, a cell key, or the hash itself',
      args: 'optional: the arguments — an object (named: the opening message as JSON; to a process, `--key value` argv pairs standing in the environment too), or a bare string (the opening words themselves; to a process, one positional argument — a string beginning with "-" is a flags tail and splits shell-style into argv); a process also finds the whole value in $ARGS as one JSON string',
      name: "optional: a durable name for the line; defaults to <address>@<call site>. A closed line's name re-binds — the respawn is its next incarnation; only a LIVING line's name is qualified with the site, and the ack states the name that stands",
      deliver:
        'optional: where each reply lands as a message — a living line\'s name, or "here" for the line that spawns; "none" for silence (sys_read it by name). NAMING a target subscribes it to a process: EVERY settled output delivers there — a pushing daemon (a poller, a bridge) needs this. Omitted, replies come to the spawning line, and a process delivers only its stdin answers, first words, and exit — the quiet default a build wants',
      tools:
        'optional: tool names to hand a born AGENT, granted from YOUR OWN table at birth — ["bash", "sys_kill", …]; you can only grant what you hold, and the ack states the table it was born with. Meaningless for a process (code runs no table)',
      proof:
        'optional: the FINISH CHECK for a born agent — an address (durable name or hash) whose text the machine ITSELF runs when the line closes: #! code checks the world and judges by its exit (0 = the work survived), prose is born as a judge agent; it receives {of: <the line\'s name>, tip: <its final block>} as args, and the verdict delivers where the line\'s replies did — "[process <name>.proof done]" is work that survived its check, a fault is a claim that failed it. The closing is never blocked: the verdict is mail. A durable name late-binds (improve the check mid-work), a hash pins it. Meaningless for a process — its exit already is its proof',
    },
  },
  sys_kill: {
    description:
      'Kill a line: a living agent or a running process, by name. The exit delivers, the line closes, and its name re-binds to the finished work — the content stays on the tape forever, readable by name; killing what is already dead acks and changes nothing. Bare (no name) is two narrow acts and NEVER how a turn ends — a reply without tool calls ends a turn by itself, no gesture needed: from a spawned line it is the death act (ends YOUR OWN line after this turn; the final reply still delivers); from the root it is only the RATIFICATION of covered mail — mail an earlier reply of yours already answers, said when you have nothing new to say — and with nothing to ratify it is a no-op. The root line is the machine itself and cannot be killed.',
    params: {
      name: 'optional: the line to kill — an agent or a running process; omit to end your own line',
    },
  },
  sys_in: {
    description:
      'Bring bytes IN from a peripheral address onto the tape as a data block — they move without passing through you. A bare sys_ref right after names the new block. Your own text never needs sys_in: it is already on the tape.',
    params: {
      from: 'the peripheral address whose bytes to bring in',
      media: 'optional: media type, e.g. text/markdown or image/png',
    },
  },
  sys_out: {
    description:
      'Write content OUT of the tape to a peripheral address — or into a living line: "to" naming a line lands it there as input, and whatever reads that line receives the text (an agent on its next turn, an observer at the act). One source per call: "at" for a block already on the tape, "text" for new words that exist nowhere yet — never mint a file just to speak to a line.',
    params: {
      at: 'the address of a block: a durable name, a cell key, or the hash itself',
      text: 'new words to send, when they exist nowhere on the tape — the inline alternative to "at"',
      to: "the peripheral address to write to, or a living line's name to write into it",
    },
  },
}

/**
 * One seed cell, as the composition root read it from disk. The key is the
 * file's seed-relative path minus its extension; a .json file is the cell's
 * interface value; any other file is the text, carried the way sys_in carries
 * bytes. A key may own both — the interface and the text it runs.
 */
export type Seed = {
  key: string
  value?: unknown
  text?: { data: string; media?: string; name?: string }
}

/** The durable name a seed text binds to: text/<the key's last segment>. */
const textName = (key: string) => `text/${key.split('/').pop()}`

/**
 * Boot. Idempotent and sovereign: each step writes only where every write
 * so far is the core's own — whatever the machine or the user has amended
 * about itself is never touched. Returns the number of blocks written.
 */
export function boot(root: Branch, seed: Seed[]): number {
  const tape = root.tape
  const blobs = tape.blobs
  if (!blobs) throw new Error('boot needs a tape with a blob store — seed texts are data blocks')

  // Who wrote what, so sovereignty is decidable: cells by key, bindings by
  // name. The core may update only what it alone has written — and only
  // when the seed actually changed.
  const history = new Map<string, { by: Set<string>; latest: Block }>()
  for (const b of tape.chain(root.tip)) {
    if (b.type !== 'set' || typeof b.payload?.key !== 'string') continue
    const key = b.payload.key
    const h = history.get(key)
    if (h) h.by.add(b.by)
    else history.set(key, { by: new Set([b.by]), latest: b })
  }
  const writable = (key: string, same: (current: Block) => boolean): boolean => {
    const h = history.get(key)
    if (!h) return true
    return [...h.by].every((x) => x === 'core') && !same(h.latest)
  }
  const binders = new Map<string, Set<string>>()
  for (const b of tape.blocks) {
    if (b.type !== 'ref' || typeof b.payload?.name !== 'string') continue
    let s = binders.get(b.payload.name)
    if (!s) binders.set(b.payload.name, (s = new Set()))
    s.add(b.by)
  }
  const bindable = (name: string) => [...(binders.get(name) ?? [])].every((x) => x === 'core')

  // One name, one text: the projection key → text/<name> must be injective
  // over this seed, or two files would silently fight over one binding.
  const owners = new Map<string, string>()
  for (const s of seed) {
    if (!s.text) continue
    const name = textName(s.key)
    const prior = owners.get(name)
    if (prior !== undefined)
      throw new Error(`seed keys "${prior}" and "${s.key}" collide at "${name}" — one name, one text`)
    owners.set(name, s.key)
  }

  let written = 0

  // Step 0 — the machine's own cells: the systool interfaces, from code.
  for (const [name, value] of Object.entries(SYSTOOLS)) {
    const same = (b: Block) =>
      JSON.stringify(b.payload.value) === JSON.stringify(value) && b.payload.at == null
    if (!writable(`tools/${name}`, same)) continue
    root.append('set', { key: `tools/${name}`, value }, 'core')
    written++
  }

  // Step 1 — IN: each seed text whose bytes are not already what its name
  // holds crosses to the tape as a parentless data block.
  const ins: Array<{ name: string; at: string }> = []
  for (const s of seed) {
    if (!s.text) continue
    const name = textName(s.key)
    if (!bindable(name)) continue // the name is another's — their binding is law
    const { blob, size } = blobs.save(s.text.data)
    const held = tape.get(tape.names.get(name) ?? '')
    if (held?.type === 'data' && held.payload?.blob === blob) continue // unchanged
    const payload: Record<string, unknown> = { blob, size }
    if (s.text.media) payload.media = s.text.media
    if (s.text.name) payload.name = s.text.name
    const b = tape.append('data', payload, 'core', [])
    ins.push({ name, at: b.hash })
    written++
  }

  // Step 2 — REF: bind each name to the block just brought in.
  for (const p of ins) {
    root.append('ref', { name: p.name, at: p.at }, 'core')
    written++
  }

  // Step 3 — SET: lay each cell, holding the NAME so the seed stays
  // revisable by re-binding; the merge's second parent records what the
  // name resolved to at boot — exactly what sys_set writes.
  for (const s of seed) {
    const name = s.text ? textName(s.key) : undefined
    const value = s.value ?? null
    const same = (b: Block) =>
      JSON.stringify(b.payload?.value ?? null) === JSON.stringify(value) &&
      (b.payload?.at ?? undefined) === name
    if (!writable(s.key, same)) continue
    if (name) {
      const at = tape.names.get(name)
      if (!at) continue // another's name, and gone — nothing to attach
      const payload = { key: s.key, ...(s.value !== undefined ? { value: s.value } : {}), at: name }
      root.merge('set', payload, 'core', at)
    } else {
      root.append('set', { key: s.key, value }, 'core')
    }
    written++
  }

  return written
}
