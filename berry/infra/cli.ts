/**
 * The shell roads' shared scaffold, spelled once: the argv flag reader
 * and the teaching exit — every repo-root script (closure, peer, evict)
 * reads its flags and refuses through here.
 */

export const die = (teaching: string): never => {
  console.error(teaching)
  process.exit(2)
}

/** Every value of a repeatable flag, in argv order. */
export const flagsOf = (args: readonly string[], name: string): readonly string[] => {
  const out: string[] = []
  for (let at = 0; at < args.length; at++) {
    const held = args[at + 1]
    if (args[at] === name && held !== undefined) out.push(held)
  }
  return out
}

export const flagOf = (args: readonly string[], name: string): string | undefined => flagsOf(args, name)[0]
