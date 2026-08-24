import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { CommandLine } from "../infra/cli.ts"
import type { WireContent } from "../server/wire.ts"
import { MachineClient } from "./client.ts"

class Console {
  readonly #client: MachineClient

  constructor(args: readonly string[]) {
    const line = new CommandLine(args)
    this.#client = new MachineClient(line.value("--server") ?? "http://127.0.0.1:8787")
  }

  async run(): Promise<void> {
    const lines = createInterface({ input: stdin, output: stdout })
    try {
      for (;;) {
        const input = (await lines.question("> ")).trim()
        if (input === "/quit" || input === "/exit") return
        if (input === "/interrupt") {
          await this.#client.interrupt()
          continue
        }
        if (input === "") continue
        await this.#client.send(input)
        const page = await this.#client.settle()
        const output = [...page.trace].reverse().find((block) => block.body.kind === "output")
        if (output?.body.kind === "output") console.log(this.#text(output.body.completion.content))
      }
    } finally {
      lines.close()
    }
  }

  #text(content: WireContent): string {
    return content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block : JSON.stringify(part.value)).join(" ")
  }
}

await new Console(process.argv.slice(2)).run()
