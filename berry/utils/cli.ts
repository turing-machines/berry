/** Consume one option pair, leaving positional arguments in their original order. */
export function takeOption(args: string[], name: string, fallback: string): string {
  const at = args.indexOf(name)
  if (at < 0) return fallback
  const value = args[at + 1]
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} requires a value`)
  args.splice(at, 2)
  return value
}

export class CommandLine {
  readonly #args: readonly string[]

  constructor(args: readonly string[]) {
    this.#args = args
  }

  value(name: string): string | undefined {
    const at = this.#args.indexOf(name)
    return at === -1 ? undefined : this.#args[at + 1]
  }

  fail(diagnostic: string): never {
    console.error(diagnostic)
    process.exit(2)
  }
}
