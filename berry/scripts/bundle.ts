import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { CommandLine } from "../infra/cli.ts"
import { DirectoryBundle } from "./directory.ts"

class BundleCommand {
  readonly #args: readonly string[]
  readonly #line: CommandLine

  constructor(args: readonly string[]) {
    this.#args = args
    this.#line = new CommandLine(args)
  }

  async run(): Promise<void> {
    const operation = this.#args[0]
    const source = this.#args[1]
    const output = this.#line.value("--out")
    if (operation === "fold" && source !== undefined && output !== undefined) {
      const captured = await DirectoryBundle.capture(resolve(source))
      writeFileSync(resolve(output), captured.bundle.encode())
      console.log(captured.root.value)
      return
    }
    if (operation === "unfold" && source !== undefined && output !== undefined) {
      DirectoryBundle.decode(new Uint8Array(readFileSync(resolve(source)))).install(resolve(output))
      return
    }
    if (operation === "inspect" && source !== undefined) {
      const captured = DirectoryBundle.decode(new Uint8Array(readFileSync(resolve(source))))
      console.log(JSON.stringify({ roots: captured.bundle.closure.roots.map((root) => root.value), entries: captured.bundle.closure.entries.length }))
      return
    }
    this.#line.fail("usage: node scripts/bundle.ts fold <directory> --out <bundle> | unfold <bundle> --out <directory> | inspect <bundle>")
  }
}

await new BundleCommand(process.argv.slice(2)).run()
