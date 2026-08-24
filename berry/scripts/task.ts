import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Composition } from "../composition/runtime.ts"
import { CommandLine } from "../infra/cli.ts"
import type { Content } from "../memory/block.ts"

class TaskCommand {
  readonly #line: CommandLine

  constructor(args: readonly string[]) {
    this.#line = new CommandLine(args)
  }

  async run(): Promise<void> {
    const direct = this.#line.value("--prompt")
    const file = this.#line.value("--file")
    if ((direct === undefined) === (file === undefined)) this.#line.fail('usage: node scripts/task.ts (--prompt "task" | --file task.md)')
    const prompt = direct ?? readFileSync(resolve(file as string), "utf8")
    const composition = new Composition(process.env)
    composition.world.input([{ kind: "text", text: prompt }])
    const result = await composition.world.run()
    const output = [...composition.world.lineage()].reverse().find((block) => block.body.kind === "output")
    if (output?.body.kind !== "output") throw new Error("machine settled without an output")
    const answer = this.#text(output.body.completion.content)
    console.log(answer)
    console.log(JSON.stringify({ berry: { head: result.head, halted: result.halted, steps: result.steps } }))
  }

  #text(content: Content): string {
    return content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block.value : JSON.stringify(part.value)).join(" ")
  }
}

await new TaskCommand(process.argv.slice(2)).run()
