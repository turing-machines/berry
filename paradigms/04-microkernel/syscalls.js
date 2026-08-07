/**
 * THE WAIST — five primitives, COUNTED. A sixth requires an admission
 * answer written in this file, beside the operation, in the shape below:
 *
 *   why: the one sentence saying what would be IMPOSSIBLE above the waist
 *        without this primitive.
 *
 * The admission test (Liedtke, in this system's own words): an operation
 * is justified only if nothing above the waist could implement it. Note
 * what is deliberately ABSENT: no `search`, no `list`, no `format`, no
 * `retry`, no `log`. Every one of those is buildable from these five, and
 * a waist that admits the buildable stops being a waist.
 */
export const SYSCALLS = {
  say: {
    why: 'a caller cannot put words on the record without the record',
    run: (k, { words }, by) => k._append('said', words, by).seq,
  },
  name: {
    why: 'a name must outlive any single caller — it is kernel state, not a variable',
    run: (k, { name, at }, by) => {
      if (k._resolve(name)?.type === 'cell') throw new Error(`"${name}" is a live cell key — a name here would shadow it`)
      k._bind(name, at)
      return `${name} → ${at}`
    },
  },
  lay: {
    why: 'the interpreted part of the world — what userland IS — must be writable from inside',
    run: (k, { key, value }, by) => {
      if (k.names.has(key)) throw new Error(`"${key}" is a durable name, not a cell`)
      k._lay(key, value)
      return value === null ? `cleared ${key}` : `${key} laid`
    },
  },
  read: {
    why: 'nothing above can see the record; the record is the kernel',
    run: (k, { at }) => {
      const found = k._resolve(String(at))
      if (!found) throw new Error(`nothing named "${at}" — known: ${[...k.names.keys(), ...k.cells.keys()].join(', ') || '(none)'}`)
      return found.payload
    },
  },
  run: {
    why: 'starting a computation is not something a computation can do for itself',
    run: (k, { at, args }, by, sys) => {
      const cell = k._resolve(String(at))
      if (!cell) throw new Error(`nothing to run at "${at}"`)
      // Userland is DATA the kernel interprets — not code the kernel imports.
      return sys.interpret(cell.payload, args, by)
    },
  },
}

/** The counted waist. The number is the tripwire; keep it in the witness too. */
export const WAIST = Object.keys(SYSCALLS)

export const call = (kernel, sys, name, args, by = 'user') => {
  const op = SYSCALLS[name]
  if (!op) throw new Error(`unknown syscall "${name}" — the waist is: ${WAIST.join(', ')}`)
  return op.run(kernel, args ?? {}, by, sys)
}
