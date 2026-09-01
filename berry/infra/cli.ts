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
