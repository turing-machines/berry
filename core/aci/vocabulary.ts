/**
 * The machine's manual about ITSELF: the systool declarations — the
 * schemas a model reads on every step. This module hides ONE decision:
 * how the machine's own gestures are DESCRIBED to a language processor.
 * These strings revise on the word clock — every tape-bought teaching
 * about a gesture lands here or in protocol.ts — while boot (genesis.ts),
 * which lands them as cells, changes on the sovereignty clock. The one
 * seed that lives in code: these declare the machine's own operations,
 * and the machine exists before any disk is read.
 *
 * The interfaces are cells with no entry point — the machine itself is
 * the implementation, dispatched by key. Being cells, they are visible,
 * revocable, and equipped per agent by granting (one set naming the
 * cell); the core holds only the operations.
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
      "Run whatever lies at an address, detached: return at once. When the tape holds nothing by that name, \"at\" reads as a peripheral file address: the bytes are ingested onto the tape first (a data block with provenance) and THAT block runs — re-spawning the path after an edit ingests the revision. Text opening with #! is a PROCESS on its own line — args arrive the classical way, as `--key value` argv pairs (a multi-word key spells its flag with hyphens: chat_id → --chat-id; and stands in the environment as given), its settled output lands on the line as blocks, sys_out(at, to: name) writes into its stdin, each settled answer to a write delivers as a message, and its exit delivers and closes the line (a one-shot command is simply a process that exits at once; a daemon is one that stays). Any other text is born as an AGENT: a named line this machine steps — the args land as its opening message and earn its first turn; each turn's final reply delivers as a message; between turns it WAITS, woken by any block landing on its line (sys_out(at, to: name), a spawn delivering there, a reply); it lives until sys_kill. Either way sys_read(name) watches the line live.",
    params: {
      at: 'the address of a block: a durable name, a cell key, or the hash itself',
      args: 'optional: the arguments — an object (named: the opening message as JSON; to a process, `--key value` argv pairs — flags spelled with hyphens — standing in the environment too), or a bare string (the opening words themselves; to a process, one positional argument — a string beginning with "-" is a flags tail and splits shell-style into argv); a process also finds the whole value in $ARGS as one JSON string',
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
 * The systools: the operations no model can perform for itself. The name
 * set IS the declarations' keys — one list by construction, never two
 * statements pinned by a witness: dispatch (systools.ts) owns the
 * behavior, this module owns the names and interfaces, and an image that
 * lacks the cell lacks the systool.
 */
export const SYSTOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(SYSTOOLS))
