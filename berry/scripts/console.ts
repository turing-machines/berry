import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { CommandLine } from "../infra/cli.ts"
import { wireContent, type WireContent } from "../server/wire.ts"
import { MachineClient } from "./client.ts"

const textOf = (content: WireContent): string =>
  content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block : part.kind === "quote" ? part.text : JSON.stringify(part.value)).join(" ")

const run = async (args: readonly string[]): Promise<void> => {
  const client = new MachineClient(new CommandLine(args).value("--server") ?? "http://127.0.0.1:8787")
  const lines = createInterface({ input: stdin, output: stdout })
  try {
    for (;;) {
      const input = (await lines.question("> ")).trim()
      if (input === "/quit" || input === "/exit") return
      if (input === "/interrupt") {
        await client.interrupt()
        continue
      }
      if (input === "") continue
      await client.send(input)
      const page = await client.settle()
      const output = page.trace.findLast((block) => block.body.kind === "output")
      if (output?.body.kind === "output") console.log(textOf(wireContent(output.body.items)))
    }
  } finally {
    lines.close()
  }
}

await run(process.argv.slice(2))
