import { CommandLine } from "../utils/cli.ts"
import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { MachineClient } from "./client.ts"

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
      const state = await client.settle()
      if (state.failure) console.error(state.failure)
      const context = await client.compile()
      const output = context.messages.findLast((message) => message.role === "assistant")
      if (output !== undefined) console.log(output.content.map((part) => part.kind === "text" ? part.text : `data ${part.address} ${part.mediaType}`).join("\n"))
    }
  } finally {
    lines.close()
  }
}

await run(process.argv.slice(2))
