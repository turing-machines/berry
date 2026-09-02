import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Composition } from "../composition/runtime.ts"
import { CommandLine } from "../infra/cli.ts"
import type { Content } from "../memory/block.ts"
import { ProcessorFault } from "../processor/fault.ts"

const textOf = (content: Content): string =>
  content.map((part) => part.kind === "text" ? part.text : part.kind === "block" ? part.block.value : part.kind === "quote" ? `[${part.block.value}]` : JSON.stringify(part.value)).join(" ")

const run = async (args: readonly string[]): Promise<void> => {
  const line = new CommandLine(args)
  const direct = line.value("--prompt")
  const file = line.value("--file")
  if ((direct === undefined) === (file === undefined)) line.fail('usage: node scripts/task.ts (--prompt "task" | --file task.md)')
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
  const output = composition.world.lineage().findLast((block) => block.body.kind === "output")
  if (output?.body.kind !== "output") throw new Error(fault === undefined ? "machine settled without an output" : `machine trapped without an output: ${fault}`)
  console.log(textOf(output.body.completion.content))
  console.log(JSON.stringify({ berry: { head: result.head, halted: result.halted, steps: result.steps, ...(fault === undefined ? {} : { fault }) } }))
}

await run(process.argv.slice(2))
