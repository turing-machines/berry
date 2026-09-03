import { Composition } from "./composition/runtime.ts"

const [model, ...words] = process.argv.slice(2)
const input = words.join(" ")
if (model === undefined || model === "" || input === "") throw new Error('usage: node live.ts <catalog-model> "<input>"')

const composition = new Composition({ ...process.env, BERRY_MODEL: model, BERRY_DIR: ".berry-live" })
try {
  const result = await composition.world.input([{ kind: "text", text: input }])
  const context = composition.world.compile()
  const answer = [...context.messages].reverse().find((message) => message.role === "assistant")?.content ?? ""
  process.stdout.write(`${result.head}\n${answer}\n`)
} finally {
  await composition.shutdown()
}
