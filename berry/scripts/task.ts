import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Composition } from "../composition/runtime.ts"
import { CommandLine } from "../infra/cli.ts"
import type { Content } from "../memory/block.ts"
import { ProcessorFault } from "../processor/fault.ts"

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
    const composition = new Composition(process.env, [{ kind: "text", text: prompt }])
    let result: Readonly<{ head: string; halted: boolean; steps: number }>
    let fault: string | undefined
    try {
      result = await composition.world.run()
    } catch (error) {
      // A terminal fault is already a committed Block on the record, and the
      // standing deliverables are on disk: report what stands instead of
      // dying over it. Only a machine with no output at all still fails.
      fault = error instanceof ProcessorFault ? error.code : error instanceof Error ? error.message : String(error)
      result = { head: composition.world.registers.head.value, halted: composition.world.halted, steps: 0 }
    }
    const output = [...composition.world.lineage()].reverse().find((block) => block.body.kind === "output")
    if (output?.body.kind !== "output") throw new Error(fault === undefined ? "machine settled without an output" : `machine trapped without an output: ${fault}`)
    const answer = this.#text(output.body.completion.content)
    console.log(answer)
    console.log(JSON.stringify({ berry: { head: result.head, halted: result.halted, steps: result.steps, ...(fault === undefined ? {} : { fault }) } }))
  }

  #text(content: Content): string {
    return content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block.value : JSON.stringify(part.value)).join(" ")
  }
}

await new TaskCommand(process.argv.slice(2)).run()
