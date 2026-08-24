export class CommandLine {
  readonly #args: readonly string[]

  constructor(args: readonly string[]) {
    this.#args = args
  }

  values(name: string): readonly string[] {
    const out: string[] = []
    for (let at = 0; at < this.#args.length; at += 1) {
      const value = this.#args[at + 1]
      if (this.#args[at] === name && value !== undefined) out.push(value)
    }
    return out
  }

  value(name: string): string | undefined {
    return this.values(name)[0]
  }

  fail(diagnostic: string): never {
    console.error(diagnostic)
    process.exit(2)
  }
}
